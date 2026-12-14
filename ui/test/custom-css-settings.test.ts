// @vitest-environment happy-dom
import { CUSTOM_CSS_OFF_KEY, customCss, customCssSheet, installCustomCss, resetCustomCss } from '../src/state/custom-css.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME, themeFile } from '../src/state/custom-theme.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * Advanced settings' Use custom CSS (the owner's final layout, 2026-12-14):
 * the last row of Experimental features, a switch -- off, the text is kept
 * and nothing applied -- whose words open the editor, a page of its own:
 * Reset (to the commented default theme), Import and Export on the left,
 * Cancel and Save on the right; nothing applies until Save.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Shadowed = HTMLElement & { updateComplete: Promise<unknown> };
const sheetText = () => [...(customCssSheet()?.cssRules ?? [])].map((r) => r.cssText).join('\n');

async function opened(edit = true) {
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
    if (edit) await click(prefs, prefs.shadowRoot!, 'button.custom-css-edit');
    return { prefs, root: prefs.shadowRoot!, store };
}

async function type(prefs: Shadowed, area: HTMLTextAreaElement, text: string) {
    area.value = text;
    area.dispatchEvent(new Event('input'));
    await prefs.updateComplete;
}

async function click(prefs: Shadowed, root: ShadowRoot, sel: string) {
    root.querySelector<HTMLButtonElement>(sel)!.click();
    await prefs.updateComplete;
    await wait(0);
    await prefs.updateComplete;
}

afterEach(() => {
    resetCustomCss();
    localStorage.removeItem(CUSTOM_CSS_OFF_KEY);
    installCustomCss('');
    document.body.replaceChildren();
});

describe('Advanced settings, Use custom CSS', () => {
    it('ends Experimental features with two rows: Use custom CSS, a switch alone, then Edit custom CSS with its chevron', async () => {
        const { root } = await opened(false);
        const cards = [...root.querySelectorAll('.card')];
        expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(['Logs and debug', 'Experimental features']);
        const rows = [...cards[1].querySelectorAll('.rows > .row')];
        const [use, edit] = rows.slice(-2);
        expect(use!.querySelector('.title')!.textContent!.trim()).toBe('Use custom CSS');
        expect(use!.querySelector('.sub')!.textContent!.trim()).toBe('With great power comes great responsibility');
        expect(use!.querySelector('.switch.custom-css-on')!.getAttribute('aria-checked')).toBe('true');
        expect(use!.querySelector('button:not(.switch)')).toBeNull();
        expect(edit!.matches('button.row.action.custom-css-edit')).toBe(true);
        expect(edit!.querySelector('.title')!.textContent!.trim()).toBe('Edit custom CSS');
        expect(edit!.querySelector('.trail svg, .trail .chev, .trail')).not.toBeNull();
        // The raw settings editor after the gateways' encryption, before custom CSS.
        expect(rows.at(-3)!.classList.contains('raw-open')).toBe(true);
        expect(root.querySelector('.custom-css-warning, .custom-css-import, .custom-css-export, textarea')).toBeNull();
    });

    it('Edit custom CSS opens the editor with the switch off too', async () => {
        localStorage.setItem(CUSTOM_CSS_OFF_KEY, '1');
        const { root } = await opened();
        expect(root.querySelector('textarea.custom-css-text')).not.toBeNull();
        expect(root.querySelector('.custom-css-off')).not.toBeNull();
    });

    it('the editor: the field, then Reset, Import, Export, Cancel and Save', async () => {
        const { root } = await opened();
        expect(root.querySelector('.crumb')).not.toBeNull();
        const area = root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        expect(area.value).toBe('');
        expect(area.getAttribute('maxlength')).toBe('65536');
        expect(area.getAttribute('spellcheck')).toBe('false');
        const foot = root.querySelector('.css-foot')!;
        expect([...foot.querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Reset', 'Import', 'Export', 'Cancel', 'Save']);
        expect([...foot.querySelectorAll('.css-lead button')].map((b) => b.textContent!.trim())).toEqual(['Reset', 'Import', 'Export']);
        expect(foot.querySelector('.css-save')!.classList.contains('btn--quiet')).toBe(false);
        expect(foot.querySelector('.css-clear')).toBeNull();
        expect(root.querySelector<HTMLButtonElement>('.css-save')!.disabled).toBe(true);
    });

    it('applies only on Save, and goes back', async () => {
        const { prefs, root } = await opened();
        await type(prefs, root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!, '.mine { color: red; }');
        expect(sheetText()).toBe('');
        await click(prefs, root, '.css-save');
        expect(sheetText()).toContain('.mine');
        expect(customCss()).toBe('.mine { color: red; }');
        expect(root.adoptedStyleSheets).toContain(customCssSheet());
        expect(root.querySelector('textarea.custom-css-text')).toBeNull();
        expect(root.querySelector('.switch.custom-css-on')).not.toBeNull();
    });

    it('Cancel goes back without applying', async () => {
        const { prefs, root } = await opened();
        await type(prefs, root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!, '.mine { color: red; }');
        await click(prefs, root, '.css-cancel');
        expect(customCss()).toBe('');
        expect(root.querySelector('textarea.custom-css-text')).toBeNull();
        await click(prefs, root, 'button.custom-css-edit');
        expect(root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!.value).toBe('');
    });

    it('Reset fills the field with the commented default theme only, without a confirm; saved, it changes nothing', async () => {
        localStorage.setItem('anotherim.custom-css', '.a { color: red; }');
        installCustomCss('');
        const { prefs, root, store } = await opened();
        const area = () => root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        expect(area().value).toBe('.a { color: red; }');
        await click(prefs, root, '.css-default');
        expect(area().value).toBe(DEFAULT_THEME);
        expect(customCss()).toBe('.a { color: red; }');
        expect(store.ui.state.dialog).toBeNull();
        await click(prefs, root, '.css-save');
        expect(customCss()).toBe(DEFAULT_THEME);
        expect(sheetText()).toBe('');
    });

    it('Import puts a theme file in the field, Save applies it; a file without the header is refused', async () => {
        const { prefs, root, store } = await opened();
        const toasts: string[] = [];
        store.ui.subscribe((s) => s.toast && toasts.push(s.toast));
        const pick = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('input.theme-file')!;
            Object.defineProperty(input, 'files', { value: [new File([text], 'x.another-theme.css', { type: 'text/css' })], configurable: true });
            input.dispatchEvent(new Event('change'));
            await vi.waitFor(() => expect(true).toBe(true));
            await wait(10);
            await prefs.updateComplete;
        };
        await pick(':root { --gutter: 20px; }');
        expect(toasts).toContain('Not an another.im theme');
        expect(root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!.value).toBe('');
        const theme = themeFile('Mine', '1', ':root { --gutter: 20px; }');
        await pick(theme);
        expect(root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!.value).toBe(theme);
        expect(customCss()).toBe('');
        await click(prefs, root, '.css-save');
        expect(customCss()).toBe(theme);
    });

    it('the switch off keeps the text and applies nothing; on again, it applies', async () => {
        localStorage.setItem('anotherim.custom-css', '.a { color: red; }');
        installCustomCss('');
        const { prefs, root } = await opened(false);
        expect(sheetText()).toContain('.a');
        await click(prefs, root, '.switch.custom-css-on');
        expect(root.querySelector('.switch.custom-css-on')!.getAttribute('aria-checked')).toBe('false');
        expect(sheetText()).toBe('');
        expect(customCss()).toBe('.a { color: red; }');
        await click(prefs, root, '.switch.custom-css-on');
        expect(sheetText()).toContain('.a');
    });

    it('says what was removed because it loads from the network', async () => {
        const { prefs, root } = await opened();
        await type(prefs, root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!, '@import "a.css"; .a { background: url(https://e.example/p.png) }');
        await click(prefs, root, '.css-save');
        const note = root.querySelector('.custom-css-removed')!;
        expect(note.textContent!.trim()).toBe('Removed (loads from the network): @import, https://e.example/p.png');
        expect(note.getAttribute('role')).toBe('alert');
        expect(sheetText()).not.toContain('https');
    });

    it('says when this start runs without it (safe mode)', async () => {
        localStorage.setItem('anotherim.custom-css', '.a { color: red; }');
        installCustomCss('?nocss');
        const { prefs, root } = await opened(false);
        // The switch shows off and held, saying why.
        const sw = root.querySelector<HTMLButtonElement>('.switch.custom-css-on')!;
        expect(sw.getAttribute('aria-checked')).toBe('false');
        expect(sw.disabled).toBe(true);
        expect(sw.closest('.row')!.querySelector('.sub')!.textContent!.trim()).toBe('Off for this start (safe mode).');
        await click(prefs, root, 'button.custom-css-edit');
        expect(root.querySelector('.custom-css-safe')!.textContent!.trim()).toBe('Off for this start (safe mode).');
        expect(root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!.value).toBe('.a { color: red; }');
        expect(sheetText()).toBe('');
    });
});
