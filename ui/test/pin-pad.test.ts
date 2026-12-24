// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/views/pin-pad.js';
import type { AimPinPad } from '../src/views/pin-pad.js';
import { applyScreenProtect } from '../src/state/screen-protect.js';

/*
 * The PIN's own keypad (docs/android-pin.md): digits, backspace and OK as
 * buttons, no text field; what was entered never leaves it but once, and a
 * screen reader hears only how many digits are in.
 */

afterEach(() => {
    document.body.replaceChildren();
    delete (window as { AndroidShell?: unknown }).AndroidShell;
});

async function pad(props: Partial<AimPinPad> = {}) {
    const el = Object.assign(document.createElement('aim-pin-pad') as AimPinPad, props);
    const given: string[] = [];
    el.addEventListener('pin-entered', (e) => given.push((e as CustomEvent<{ pin: string }>).detail.pin));
    document.body.replaceChildren(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const press = async (keys: string) => {
        for (const k of keys) {
            root.querySelector<HTMLButtonElement>(k === '<' ? '.back' : k === '=' ? '.ok' : `[data-key="${k}"]`)!.click();
            await el.updateComplete;
        }
    };
    const type = async (...keys: string[]) => {
        for (const key of keys) {
            window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            await el.updateComplete;
        }
    };
    const entered = () => root.querySelector('.entered')!.textContent!.trim();
    return { el, root, given, press, type, entered, on: () => root.querySelectorAll('.dot.on').length };
}

describe('the PIN keypad', () => {
    it('gives the digits once on OK, and forgets them', async () => {
        const p = await pad();
        await p.press('907512<3=');
        expect(p.given).toEqual(['907513']);
        expect([p.on(), p.entered()]).toEqual([0, '0 digits entered']);
        await p.press('=');
        expect(p.given).toHaveLength(1);
    });

    it('OK waits for the shortest PIN; digits past the longest are not taken', async () => {
        const p = await pad({ min: 6, max: 8 });
        await p.press('12345');
        expect(p.root.querySelector<HTMLButtonElement>('.ok')!.disabled).toBe(true);
        await p.type('Enter');
        expect(p.given).toEqual([]);
        await p.press('6789');
        expect(p.on()).toBe(8);
        await p.press('=');
        expect(p.given).toEqual(['12345678']);
    });

    it('a keyboard types on it: digits, Backspace, Enter; not with Ctrl, not into a field elsewhere, not behind a dialog', async () => {
        const p = await pad();
        await p.type('1', '2', 'x', 'Backspace', '3', '4', '5', '6', '7');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '9', ctrlKey: true }));
        const field = document.createElement('input');
        document.body.append(field);
        field.dispatchEvent(new KeyboardEvent('keydown', { key: '9', bubbles: true, composed: true }));
        p.el.setAttribute('inert', '');
        await p.type('9');
        p.el.removeAttribute('inert');
        await p.type('Enter');
        expect(p.given).toEqual(['134567']);
    });

    it('disabled takes nothing and drops what was in', async () => {
        const p = await pad();
        await p.press('123');
        p.el.disabled = true;
        await p.el.updateComplete;
        await p.type('4');
        expect(p.on()).toBe(0);
        expect([...p.root.querySelectorAll('button')].every((b) => b.disabled)).toBe(true);
    });

    it('has no text field; every key is a named button; the dots say how many, never which', async () => {
        const p = await pad();
        expect(p.root.querySelector('input, textarea')).toBeNull();
        const names = [...p.root.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
        expect(names).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Backspace', '0', 'OK']);
        await p.press('8');
        expect(p.entered()).toBe('1 digit entered');
        await p.press('97');
        expect(p.entered()).toBe('3 digits entered');
        expect(p.root.querySelector('.entered')!.getAttribute('role')).toBe('status');
        // Nothing drawn but the keys themselves names a digit that was pressed.
        expect(p.root.querySelector('.head')!.outerHTML.replace(/<!--.*?-->/gs, '')).not.toMatch(/[789]/);
        expect(p.el.outerHTML).not.toMatch(/897/);
    });

    it('says an error as an alert with the dots shaken, and a hint beside it', async () => {
        const p = await pad({ error: 'Wrong PIN', hint: 'Try again in 0:30' });
        expect(p.root.querySelector('[role=alert]')!.textContent).toBe('Wrong PIN');
        expect(p.root.querySelector('.hint')!.textContent).toBe('Try again in 0:30');
        expect(p.root.querySelector('.dots')!.classList.contains('shake')).toBe(true);
    });

    it('holds the window FLAG_SECURE while it is on screen, then what the switch said', async () => {
        const setSecure = vi.fn();
        (window as { AndroidShell?: unknown }).AndroidShell = { setSecure, pushStatus: () => '' };
        applyScreenProtect(false);
        const p = await pad();
        expect(setSecure.mock.calls).toEqual([[false], [true]]);
        applyScreenProtect(false);
        expect(setSecure).toHaveBeenLastCalledWith(true);
        p.el.remove();
        expect(setSecure).toHaveBeenLastCalledWith(false);
        applyScreenProtect(true);
        const again = await pad();
        again.el.remove();
        expect(setSecure).toHaveBeenLastCalledWith(true);
    });
});
