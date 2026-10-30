// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { keyboardOf, keyboardPops, resetKeyboard, watchKeyboard } from '../src/views/soft-keyboard.js';

/*
 * Which keyboard the keys come from (the 2026-10-30 audit of 0.7.16, M1):
 * a key only a physical keyboard sends lets the caret rules place the caret
 * again on a touch screen; an on-screen keyboard's IME key stops them.
 */

const key = (init: KeyboardEventInit & { keyCode?: number }) => new KeyboardEvent('keydown', { bubbles: true, ...init });

afterEach(() => {
    resetKeyboard();
});

describe('keyboardOf', () => {
    it('takes a printable character, Tab and the arrows with a real key code as a physical keyboard', () => {
        expect(keyboardOf(key({ key: 'a', keyCode: 65 }))).toBe('hardware');
        expect(keyboardOf(key({ key: 'Tab', keyCode: 9 }))).toBe('hardware');
        expect(keyboardOf(key({ key: 'ArrowDown', keyCode: 40 }))).toBe('hardware');
    });

    it('takes the IME key, Unidentified and a key while composing as an on-screen keyboard', () => {
        expect(keyboardOf(key({ key: 'Unidentified', keyCode: 229 }))).toBe('soft');
        expect(keyboardOf(key({ key: 'a', keyCode: 229 }))).toBe('soft');
        expect(keyboardOf(key({ key: 'a', isComposing: true }))).toBe('soft');
    });

    it('says nothing for Enter, Backspace, Space and modifiers, which a soft keyboard sends as themselves', () => {
        for (const k of ['Enter', 'Backspace', ' ', 'Shift', 'Escape']) expect(keyboardOf(key({ key: k, keyCode: 13 }))).toBeNull();
    });
});

describe('keyboardPops', () => {
    it('is true at phone width until a physical key is seen, and true again after an on-screen keyboard’s key', () => {
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 380;
        const off = watchKeyboard(window);
        try {
            expect(keyboardPops()).toBe(true);
            document.body.dispatchEvent(key({ key: 'Enter', keyCode: 13 }));
            expect(keyboardPops()).toBe(true);
            document.body.dispatchEvent(key({ key: 'x', keyCode: 88 }));
            expect(keyboardPops()).toBe(false);
            document.body.dispatchEvent(key({ key: 'Unidentified', keyCode: 229 }));
            expect(keyboardPops()).toBe(true);
        } finally {
            off();
            (window as { innerWidth: number }).innerWidth = width;
        }
    });
});
