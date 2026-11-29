// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';

import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { KEYBOARD_PAD_GUARD, keyboardPadGuarded, keyboardPadPresent, resetKeyboardPadWatch, takesText, watchTyping } from '../src/state/keyboard-pad.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { sectionId } from '../src/views/preferences.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { flush } from './fake-transport.js';

/**
 * The keyboard's touchpad (a BlackBerry KEY2's) ignored while typing: the
 * switch on Behaviour, shown only where the shell found a pad, on by
 * default, told to the shell as the store opens and whenever it moves; and
 * the page's fields' focus and typing told to the shell (KeyboardTouchpad.kt
 * does the dropping).
 */
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const g = globalThis as { AndroidShell?: unknown };

afterEach(() => {
    delete g.AndroidShell;
    resetKeyboardPadWatch();
    document.body.replaceChildren();
});

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await wait(30);
    return { backend, store };
}

type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

async function behaviour(store: Store) {
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    store.ui.open('preferences');
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector('aim-preferences') as Prefs;
    await wait(30);
    await el.updateComplete;
    el.shadowRoot!.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('behaviour')}"]`)?.click();
    await el.updateComplete;
    // Behaviour is Appearance and chats since 2026-11-29; the switch is in its folded Advanced card, under Messages.
    const head = el.shadowRoot!.querySelector<HTMLButtonElement>('button.fold-head[data-fold="look"]')!;
    if (head.getAttribute('aria-expanded') !== 'true') head.click();
    await el.updateComplete;
    return el;
}

describe('keyboard touchpad switch', () => {
    it('is on by default and the shell follows it', async () => {
        const told: boolean[] = [];
        g.AndroidShell = fakeAndroidShell({ keyboardPad: () => true, setKeyboardPadGuard: (on: boolean) => told.push(on) });
        const { backend, store } = await opened();
        expect(keyboardPadGuarded(store)).toBe(true);
        expect(told).toEqual([true]);
        store.settings.set(KEYBOARD_PAD_GUARD, '0');
        expect(told).toEqual([true, false]);
        store.settings.set(KEYBOARD_PAD_GUARD, '1');
        expect(told).toEqual([true, false, true]);
        await flush();
        await backend.stop();
    });

    it("is a switch in Appearance and chats' folded Advanced card where the shell found a pad", async () => {
        g.AndroidShell = fakeAndroidShell({ keyboardPad: () => true, setKeyboardPadGuard: () => undefined });
        const { backend, store } = await opened();
        const el = await behaviour(store);
        const toggle = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.fold.adv-look .keyboard-pad-guard')!;
        expect(toggle().closest('.row')!.textContent).toContain('Ignore keyboard touchpad while typing');
        expect(toggle().getAttribute('aria-checked')).toBe('true');
        toggle().click();
        await el.updateComplete;
        expect(store.settings.get(KEYBOARD_PAD_GUARD)).toBe('0');
        expect(toggle().getAttribute('aria-checked')).toBe('false');
        await flush();
        await backend.stop();
    });

    it('is hidden without a pad, on an older shell and in a browser', async () => {
        for (const shell of [fakeAndroidShell({ keyboardPad: () => false }), fakeAndroidShell(), undefined]) {
            if (shell) g.AndroidShell = shell;
            else delete g.AndroidShell;
            expect(keyboardPadPresent()).toBe(false);
            const { backend, store } = await opened();
            const el = await behaviour(store);
            // The row drawn before it in the open fold is there: the switch alone is left out.
            expect(el.shadowRoot!.querySelector('.fold.adv-look .muc-legacy-mentions')).not.toBeNull();
            expect(el.shadowRoot!.querySelector('.keyboard-pad-guard')).toBeNull();
            await flush();
            await backend.stop();
        }
    });
});

describe('typing told to the shell', () => {
    it('knows the fields that take text', () => {
        const ta = document.createElement('textarea');
        const text = document.createElement('input');
        const box = document.createElement('input');
        box.type = 'checkbox';
        const ro = document.createElement('textarea');
        ro.readOnly = true;
        expect(takesText(ta)).toBe(true);
        expect(takesText(text)).toBe(true);
        expect(takesText(box)).toBe(false);
        expect(takesText(ro)).toBe(false);
        expect(takesText(document.createElement('button'))).toBe(false);
        expect(takesText(null)).toBe(false);
    });

    it('says when a field is typed into, not when one is only focused', async () => {
        let typed = 0;
        g.AndroidShell = fakeAndroidShell({ typed: () => typed++ });
        watchTyping();
        const ta = document.createElement('textarea');
        const button = document.createElement('button');
        document.body.append(ta, button);
        ta.focus();
        button.focus();
        expect(typed).toBe(0);
        ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        expect(typed).toBe(1); // at most one each 250 ms
        button.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        expect(typed).toBe(1);
    });

    it('does nothing on a shell without it', () => {
        g.AndroidShell = fakeAndroidShell();
        expect(() => watchTyping()).not.toThrow();
        const ta = document.createElement('textarea');
        document.body.append(ta);
        ta.focus();
    });
});
