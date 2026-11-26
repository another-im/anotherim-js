// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { historyKey, installUndoKeys } from '../src/views/undo-keys.js';

/* Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y in a text field of the Linux app (issue #170). */
const GTK = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const WEBVIEW2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';

const key = (init: Partial<KeyboardEventInit> & { key: string }) => ({ code: '', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...init }) as KeyboardEvent;

describe('historyKey', () => {
    it('reads Ctrl+Z as undo, Ctrl+Shift+Z and Ctrl+Y as redo', () => {
        expect(historyKey(key({ key: 'z', ctrlKey: true }))).toBe('undo');
        expect(historyKey(key({ key: 'Z', ctrlKey: true, shiftKey: true }))).toBe('redo');
        expect(historyKey(key({ key: 'y', ctrlKey: true }))).toBe('redo');
    });

    it('leaves the plain letter, Cmd, Alt and Ctrl+Shift+Y alone', () => {
        expect(historyKey(key({ key: 'z' }))).toBeNull();
        expect(historyKey(key({ key: 'z', metaKey: true }))).toBeNull();
        expect(historyKey(key({ key: 'z', ctrlKey: true, altKey: true }))).toBeNull();
        expect(historyKey(key({ key: 'Y', ctrlKey: true, shiftKey: true }))).toBeNull();
        expect(historyKey(key({ key: 'a', ctrlKey: true, code: 'KeyZ' }))).toBeNull();
    });

    it("takes the key's Latin place on a layout with no Latin letter on it", () => {
        expect(historyKey(key({ key: 'я', code: 'KeyZ', ctrlKey: true }))).toBe('undo');
        expect(historyKey(key({ key: 'н', code: 'KeyY', ctrlKey: true }))).toBe('redo');
    });
});

describe('installUndoKeys', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    /** A window of its own, so one test's listeners never hear another's keys. */
    function rig(userAgent: string) {
        vi.useFakeTimers();
        const field = document.createElement('textarea');
        document.body.append(field);
        field.focus();
        const exec = vi.fn(() => true);
        Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
        const win = new EventTarget() as unknown as Window;
        Object.assign(win, { document, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) });
        installUndoKeys(win, userAgent);
        const press = (init: KeyboardEventInit, cancel = false) => {
            const e = new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true, ...init });
            if (cancel) e.preventDefault();
            Object.defineProperty(e, 'composedPath', { value: () => [field, document.body, document] });
            win.dispatchEvent(e);
        };
        const engineUndid = (inputType: string) => win.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true }));
        return { field, exec, press, engineUndid };
    }

    it('runs undo and redo in WebKitGTK when the engine did not', () => {
        const { exec, press } = rig(GTK);
        press({ key: 'z', ctrlKey: true });
        vi.runAllTimers();
        expect(exec).toHaveBeenCalledWith('undo');
        press({ key: 'Z', ctrlKey: true, shiftKey: true });
        press({ key: 'y', ctrlKey: true });
        vi.runAllTimers();
        expect(exec.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['undo', 'redo']);
    });

    it('does nothing more where the engine undid itself', () => {
        const { exec, press, engineUndid } = rig(GTK);
        press({ key: 'z', ctrlKey: true });
        engineUndid('historyUndo');
        vi.runAllTimers();
        expect(exec).not.toHaveBeenCalled();
    });

    it('leaves a key a handler took, and a field without the focus', () => {
        const { exec, press, field } = rig(GTK);
        press({ key: 'z', ctrlKey: true }, true);
        vi.runAllTimers();
        expect(exec).not.toHaveBeenCalled();
        press({ key: 'z', ctrlKey: true });
        field.blur();
        vi.runAllTimers();
        expect(exec).not.toHaveBeenCalled();
    });

    it('is not installed where the engine binds the keys: Chromium, WebView2, Android', () => {
        for (const ua of [CHROME, WEBVIEW2, ANDROID]) {
            const { exec, press } = rig(ua);
            press({ key: 'z', ctrlKey: true });
            vi.runAllTimers();
            expect(exec).not.toHaveBeenCalled();
            vi.useRealTimers();
        }
    });
});
