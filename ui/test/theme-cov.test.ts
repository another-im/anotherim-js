// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeAndroidShell } from './android-shell-fake.js';

/*
 * The theme following the system on an older embedding (a MediaQueryList
 * with addListener only, or no matchMedia at all), and the Android shell's
 * bars painted in the theme's colours, the composer's at the foot in a chat.
 */

async function fresh() {
    vi.resetModules();
    return import('../src/state/theme.js');
}

afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
    document.documentElement.removeAttribute('style');
});

describe('following the system', () => {
    it('listens with addListener where the list has no addEventListener', async () => {
        let dark = true;
        let heard: (() => void) | null = null;
        vi.stubGlobal('matchMedia', (q: string) => ({
            get matches() {
                return q.includes('dark') ? dark : !dark;
            },
            media: q,
            addListener: (fn: () => void) => (heard = fn),
        }));
        const theme = await fresh();
        theme.followSystem();
        expect(theme.currentTheme()).toBe('night');
        theme.watchSystemTheme();
        dark = false;
        heard!();
        expect(document.documentElement.dataset.theme).toBe('day');
    });

    it('does nothing where there is no matchMedia', async () => {
        vi.stubGlobal('matchMedia', undefined);
        const theme = await fresh();
        expect(() => theme.watchSystemTheme()).not.toThrow();
    });
});

describe('the Android shell’s bars', () => {
    it('are painted the header’s colour on top and the pane’s at the foot, the composer’s in a chat', async () => {
        const bars: Array<[string, string]> = [];
        (globalThis as { AndroidShell?: unknown }).AndroidShell = fakeAndroidShell({ setSystemBars: (top: string, bottom: string) => void bars.push([top, bottom]) });
        const root = document.documentElement.style;
        root.setProperty('--surface', '#202020');
        root.setProperty('--background', '#101010');
        root.setProperty('--chat-surface', '#303030');
        const theme = await fresh();
        theme.syncShellBars();
        expect(bars.at(-1)).toEqual(['#202020', '#101010']);
        theme.shellBottom('--surface');
        expect(bars.at(-1)).toEqual(['#202020', '#303030']);
        // The same pane again paints nothing new.
        const n = bars.length;
        theme.shellBottom('--surface');
        expect(bars).toHaveLength(n);
    });
});
