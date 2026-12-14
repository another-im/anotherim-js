// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

/*
 * Another page window's focus is not this window's (state/window-attention.ts):
 * the owner's laptop, 2026-12-14, a window behind the one in use read the
 * chat it had open as messages came, and the read withdrew the phone's
 * notice of them. A call window's or the XML console's focus still counts.
 */

const wins = vi.hoisted(() => ({ focused: new Set<string>(), labels: ['main', 'main-2', 'call-1', 'console-3'], me: 'main' }));

vi.mock('@tauri-apps/api/window', () => {
    const make = (label: string) => ({
        label,
        isFocused: async () => wins.focused.has(label),
        isMinimized: async () => false,
        onFocusChanged: async () => () => undefined,
        onResized: async () => () => undefined,
    });
    return {
        getCurrentWindow: () => make(wins.me),
        getAllWindows: async () => wins.labels.map(make),
    };
});

import { isPageLabel, tauriAttentionShell } from '../src/state/window-attention.js';

describe("another window's focus", () => {
    it('knows a page window by its label', () => {
        expect(['main', 'main-2', 'main-17'].map(isPageLabel)).toEqual([true, true, true]);
        expect(['main-0', 'main-1', 'main-02', 'call-1', 'console-3', 'mainx', ''].map(isPageLabel)).toEqual([false, false, false, false, false, false, false]);
    });

    it("is never this page window's own when it is another page window's", async () => {
        const shell = tauriAttentionShell();
        wins.me = 'main';
        wins.focused = new Set(['main-2']);
        expect(await shell.othersFocused!(() => undefined)).toBe(false);
        wins.me = 'main-2';
        wins.focused = new Set(['main']);
        expect(await shell.othersFocused!(() => undefined)).toBe(false);
    });

    it("is this window's own when it is a call window's or the console's", async () => {
        const shell = tauriAttentionShell();
        wins.me = 'main-2';
        wins.focused = new Set(['call-1']);
        expect(await shell.othersFocused!(() => undefined)).toBe(true);
        wins.focused = new Set(['console-3']);
        expect(await shell.othersFocused!(() => undefined)).toBe(true);
    });
});
