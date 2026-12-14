// @vitest-environment happy-dom
import { customCss, customCssSheet, installCustomCss, resetCustomCss } from '../src/state/custom-css.js';
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * Advanced settings' Custom CSS card (the user, 2026-11-22): a code field
 * applied a moment after the last key, what was removed said under it,
 * safe mode said, and Reset. A folded card since 2026-11-29: its rows are
 * drawn once its head is clicked, the warning the first of them.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Shadowed = HTMLElement & { updateComplete: Promise<unknown> };
const sheetText = () => [...(customCssSheet()?.cssRules ?? [])].map((r) => r.cssText).join('\n');

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    store.ui.open('preferences', { section: 'expert' });
    await wait(30);
    await overlays.updateComplete;
    const prefs = overlays.shadowRoot!.querySelector('aim-preferences') as Shadowed;
    await prefs.updateComplete;
    // The card is folded: its head opens it.
    prefs.shadowRoot!.querySelector<HTMLButtonElement>('button.fold-head[data-fold="css"]')!.click();
    await prefs.updateComplete;
    return { prefs, root: prefs.shadowRoot! };
}

async function type(prefs: Shadowed, area: HTMLTextAreaElement, text: string) {
    area.value = text;
    area.dispatchEvent(new Event('input'));
    await wait(450);
    await prefs.updateComplete;
}

afterEach(() => {
    resetCustomCss();
    installCustomCss('');
    document.body.replaceChildren();
});

describe('Advanced settings, Custom CSS', () => {
    it('is the last card, a fold: a one-line note first, a field, Reset off while empty', async () => {
        const { root } = await opened();
        const cards = [...root.querySelectorAll('.card')];
        const c = root.querySelector('.card.custom-css')!;
        expect(cards.at(-1)).toBe(c);
        expect(c.classList.contains('fold')).toBe(true);
        // The fold's head carries the title; the card has no heading and no description of its own.
        const head = c.querySelector<HTMLButtonElement>('button.fold-head[data-fold="css"]')!;
        expect(head.querySelector('.title')!.textContent!.trim()).toBe('Custom CSS');
        expect(head.getAttribute('aria-expanded')).toBe('true');
        expect(c.querySelector('h3, .desc')).toBeNull();
        const rows = c.querySelector('.rows')!;
        expect(rows.firstElementChild).toBe(head);
        const note = c.querySelector('.custom-css-warning')!;
        expect(head.nextElementSibling === note || head.nextElementSibling!.contains(note)).toBe(true);
        expect(note.textContent!.trim()).toBe('Unsupported; may break after updates.');
        const area = c.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        expect(area.value).toBe('');
        expect(area.getAttribute('maxlength')).toBe('65536');
        expect(area.getAttribute('spellcheck')).toBe('false');
        expect(c.querySelector<HTMLButtonElement>('button.custom-css-reset')!.disabled).toBe(true);
    });

    it('applies the text as it is typed, live, and keeps it', async () => {
        const { prefs, root } = await opened();
        const area = root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        area.value = '.mine { color: red; }';
        area.dispatchEvent(new Event('input'));
        // Not on every key: a moment after the last.
        expect(sheetText()).toBe('');
        await wait(450);
        await prefs.updateComplete;
        expect(sheetText()).toContain('.mine');
        expect(customCss()).toBe('.mine { color: red; }');
        // The preferences' own shadow root has the sheet too.
        expect(root.adoptedStyleSheets).toContain(customCssSheet());
        expect(root.querySelector<HTMLButtonElement>('button.custom-css-reset')!.disabled).toBe(false);
    });

    it('says what was removed because it loads from the network', async () => {
        const { prefs, root } = await opened();
        const area = root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        await type(prefs, area, '@import "a.css"; .a { background: url(https://e.example/p.png) }');
        const note = root.querySelector('.custom-css-removed')!;
        expect(note.textContent!.trim()).toBe('Removed (loads from the network): @import, https://e.example/p.png');
        expect(note.getAttribute('role')).toBe('alert');
        expect(sheetText()).not.toContain('https');
        await type(prefs, area, '.a { color: red }');
        expect(root.querySelector('.custom-css-removed')).toBeNull();
    });

    it('applies on leaving the field, without waiting', async () => {
        const { root } = await opened();
        const area = root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        area.value = '.blurred { color: red; }';
        area.dispatchEvent(new Event('input'));
        area.dispatchEvent(new Event('blur'));
        expect(sheetText()).toContain('.blurred');
    });

    it('Reset clears the field, the text and the sheet', async () => {
        const { prefs, root } = await opened();
        const area = root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        await type(prefs, area, '.a { color: red; }');
        root.querySelector<HTMLButtonElement>('button.custom-css-reset')!.click();
        await prefs.updateComplete;
        expect(customCss()).toBe('');
        expect(sheetText()).toBe('');
        expect(root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!.value).toBe('');
        expect(root.querySelector<HTMLButtonElement>('button.custom-css-reset')!.disabled).toBe(true);
    });

    it('says when this start runs without it (safe mode)', async () => {
        localStorage.setItem('anotherim.custom-css', '.a { color: red; }');
        installCustomCss('?nocss');
        const { root } = await opened();
        expect(root.querySelector('.custom-css-safe')!.textContent!.trim()).toBe('Off for this start (safe mode).');
        expect(root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!.value).toBe('.a { color: red; }');
        expect(sheetText()).toBe('');
    });
});
