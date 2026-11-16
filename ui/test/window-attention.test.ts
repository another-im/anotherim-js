// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { WindowAttention, type WindowAttentionShell } from '../src/state/window-attention.js';
import { flush } from './fake-transport.js';

/*
 * The desktop window as its shell sees it (state/window-attention.ts):
 * away while minimised or without the focus, by the shell's word alone,
 * since WebKitGTK keeps a minimised window "visible" (interop #34 B8-2).
 */

function fakeShell(start: { minimized: boolean; focused: boolean; others?: boolean }) {
    const st = { others: false, ...start };
    let othersChanged: () => void = () => undefined;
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
        othersFocused: async (fn) => {
            othersChanged = fn;
            return st.others;
        },
    };
    return { shell, st, focus: (f: boolean) => focus(f), resized: () => resized(), othersChanged: () => othersChanged() };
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

describe("the focus in the app's own dialog or window (review r12 L5)", () => {
    it('is not away while our Save dialog is up, and away once it is gone and the focus still elsewhere', async () => {
        const a = new WindowAttention();
        const f = fakeShell({ minimized: false, focused: true });
        a.install(f.shell, document);
        await flush();
        let close: (v: string) => void = () => undefined;
        const saved = a.ownDialog(new Promise<string>((r) => (close = r)));
        f.focus(false);
        await flush();
        expect(a.away()).toBe(false);
        expect(a.withOwn()).toBe(true);
        close('/home/ann/a.pdf');
        await expect(saved).resolves.toBe('/home/ann/a.pdf');
        expect(a.away()).toBe(true);
        expect(a.withOwn()).toBe(false);
    });

    it('is not away while a file chooser opened from the page is up, until the window has the focus again', async () => {
        const a = new WindowAttention();
        const f = fakeShell({ minimized: false, focused: true });
        a.install(f.shell, document);
        await flush();
        const input = document.createElement('input');
        input.type = 'file';
        document.body.appendChild(input);
        input.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        f.focus(false);
        await flush();
        expect(a.away()).toBe(false);
        f.focus(true);
        await flush();
        f.focus(false);
        await flush();
        expect(a.away()).toBe(true);
        // Picked or cancelled: over at once, even before the focus comes back.
        input.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        expect(a.withOwn()).toBe(true);
        input.dispatchEvent(new Event('cancel'));
        expect(a.withOwn()).toBe(false);
        expect(a.away()).toBe(true);
        input.remove();
    });

    it('is not away while another of our windows has the focus, as the shell says, and away when it goes to another app', async () => {
        const a = new WindowAttention();
        const f = fakeShell({ minimized: false, focused: true });
        a.install(f.shell, document);
        await flush();
        // The call window takes the focus.
        f.st.others = true;
        f.focus(false);
        await flush();
        expect(a.away()).toBe(false);
        expect(a.withOwn()).toBe(true);
        // From the call window to another app: the shell tells of the call window's focus change.
        f.st.others = false;
        f.othersChanged();
        await flush();
        expect(a.away()).toBe(true);
    });

    it('is away while minimised, whatever has the focus', async () => {
        const a = new WindowAttention();
        const f = fakeShell({ minimized: false, focused: true });
        a.install(f.shell, document);
        await flush();
        f.st.minimized = true;
        f.st.others = true;
        void a.ownDialog(new Promise(() => undefined));
        f.focus(false);
        await flush();
        expect(a.away()).toBe(true);
        expect(a.withOwn()).toBe(false);
    });
});

