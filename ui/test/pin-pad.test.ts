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
        expect(names).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'Backspace', 'OK']);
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

    it('a key is lit while the finger is on it and not after; one turned off under the finger too', async () => {
        const p = await pad();
        const key = (d: string) => p.root.querySelector<HTMLButtonElement>(`[data-key="${d}"]`)!;
        const lit = () => [...p.root.querySelectorAll('.down')].map((k) => k.getAttribute('data-key'));
        const finger = (d: string, type: string) => key(d).dispatchEvent(new Event(type));
        for (const end of ['pointerup', 'pointercancel', 'pointerleave']) {
            finger('4', 'pointerdown');
            expect(lit()).toEqual(['4']);
            finger('4', end);
            expect(lit()).toEqual([]);
        }
        // Two thumbs.
        finger('1', 'pointerdown');
        finger('9', 'pointerdown');
        finger('1', 'pointerup');
        expect(lit()).toEqual(['9']);
        p.el.disabled = true;
        await p.el.updateComplete;
        expect(lit()).toEqual([]);
        // What an engine keeps on after the touch is not used for the keys.
        const css = (customElements.get('aim-pin-pad') as unknown as { styles: { cssText: string }[] }).styles[1]!.cssText.replace(/\/\*.*?\*\//gs, '');
        expect(css).not.toMatch(/:active|:hover|transition/);
    });

    it('a tap takes no focus, so no key stays marked', async () => {
        const p = await pad();
        for (const b of p.root.querySelectorAll('button')) {
            const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
            b.dispatchEvent(e);
            expect(e.defaultPrevented).toBe(true);
        }
        await p.press('849205');
        await p.type('Enter');
        expect(p.given).toEqual(['849205']);
    });

    it('two thumbs at once: each touch counts as it is lifted, once, though the engine gives a click for some and none for others', async () => {
        const p = await pad();
        const key = (d: string) => p.root.querySelector<HTMLButtonElement>(`[data-key="${d}"]`)!;
        const touch = (d: string, type: string, pointerType = 'touch') => key(d).dispatchEvent(Object.assign(new Event(type), { pointerId: 1, pointerType }));
        const n = async () => (await p.el.updateComplete, p.on());
        touch('4', 'pointerdown');
        touch('6', 'pointerdown');
        touch('4', 'pointerup');
        touch('6', 'pointerup');
        expect(await n()).toBe(2);
        // One finger: the click that follows is the same press; a click with no touch before it (a screen reader's) is one.
        touch('4', 'pointerdown');
        touch('4', 'pointerup');
        key('4').click();
        expect(await n()).toBe(3);
        key('4').click();
        expect(await n()).toBe(4);
        // A finger that slid off, or began to scroll, presses nothing; a mouse waits for its click.
        for (const end of ['pointerleave', 'pointercancel']) {
            touch('5', 'pointerdown');
            touch('5', end);
            touch('5', 'pointerup');
        }
        touch('5', 'pointerdown', 'mouse');
        touch('5', 'pointerup', 'mouse');
        expect(await n()).toBe(4);
        key('5').click();
        expect(await n()).toBe(5);
    });

    it('typed on a keyboard, Enter is OK though the engine put the focus on a key; gone to a key with Tab, it is that key\u2019s', async () => {
        const p = await pad();
        const enter = () => {
            const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true });
            p.root.querySelector('[data-key="1"]')!.dispatchEvent(e);
            return e.defaultPrevented;
        };
        await p.type(...'849205');
        expect(enter()).toBe(true);
        expect(p.given).toEqual(['849205']);
        await p.type(...'849205', 'Tab');
        expect(enter()).toBe(false);
        expect(p.given).toHaveLength(1);
    });

    it('its owner fills the title, the note, the corner and what is under OK, read in that order around the keys', async () => {
        const p = await pad();
        expect([...p.root.querySelectorAll('slot, .dots, .key, .ok')].map((e) => e.getAttribute('name') ?? e.getAttribute('data-key') ?? e.classList[e.classList.length - 1])).toEqual([
            'title', 'dots', 'note', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'corner', '0', 'back', 'ok', 'under',
        ]);
    });

    it('the longest PIN has a dot for each digit; the dots shake again at the next wrong one', async () => {
        const p = await pad();
        await p.press('123456789012');
        expect(p.on()).toBe(12);
        const dots = p.root.querySelector('.dots')!;
        expect(dots.classList.contains('many')).toBe(true);
        for (let i = 0; i < 2; i++) {
            p.el.error = 'Wrong PIN';
            await p.el.updateComplete;
            expect(dots.classList.contains('shake')).toBe(true);
            dots.dispatchEvent(new Event('animationend'));
            p.el.error = '';
            await p.el.updateComplete;
            expect(dots.classList.contains('shake')).toBe(false);
        }
    });
});
