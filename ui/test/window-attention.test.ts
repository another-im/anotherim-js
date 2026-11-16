import { describe, expect, it } from 'vitest';
import { WindowAttention, type WindowAttentionShell } from '../src/state/window-attention.js';
import { flush } from './fake-transport.js';

/*
 * The desktop window as its shell sees it (state/window-attention.ts):
 * away while minimised or without the focus, by the shell's word alone,
 * since WebKitGTK keeps a minimised window "visible" (interop #34 B8-2).
 */

function fakeShell(start: { minimized: boolean; focused: boolean }) {
    const st = { ...start };
    let focus: (f: boolean) => void = () => undefined;
    let resized: () => void = () => undefined;
    const shell: WindowAttentionShell = {
        isMinimized: async () => st.minimized,
        isFocused: async () => st.focused,
        onFocusChanged: (fn) => {
            focus = fn;
        },
        onResized: (fn) => {
            resized = fn;
        },
    };
    return { shell, st, focus: (f: boolean) => focus(f), resized: () => resized() };
}

describe('the window as the shell sees it', () => {
    it('says nothing before the shell answered, then follows its focus and its minimised state', async () => {
        const a = new WindowAttention();
        expect(a.away()).toBe(false);
        const f = fakeShell({ minimized: false, focused: true });
        let told = 0;
        a.subscribe(() => told++);
        a.install(f.shell);
        await flush();
        expect(a.away()).toBe(false);
        f.focus(false);
        await flush();
        expect(a.away()).toBe(true);
        f.focus(true);
        await flush();
        expect(a.away()).toBe(false);
        // Minimised with no focus event (a compositor that keeps the focus).
        f.st.minimized = true;
        f.resized();
        await flush();
        expect(a.away()).toBe(true);
        f.st.minimized = false;
        f.resized();
        await flush();
        expect(a.away()).toBe(false);
        expect(told).toBeGreaterThanOrEqual(4);
    });

    it('starts away when the window is minimised or unfocused at install, and installs once', async () => {
        const a = new WindowAttention();
        a.install(fakeShell({ minimized: true, focused: true }).shell);
        await flush();
        expect(a.away()).toBe(true);
        const b = new WindowAttention();
        b.install(fakeShell({ minimized: false, focused: false }).shell);
        b.install(fakeShell({ minimized: false, focused: true }).shell);
        await flush();
        expect(b.away()).toBe(true);
    });
});
