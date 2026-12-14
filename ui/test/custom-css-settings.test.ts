// @vitest-environment happy-dom
import { customCss, customCssSheet, installCustomCss, resetCustomCss } from '../src/state/custom-css.js';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_THEME } from '../src/state/custom-theme.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * Advanced settings' Custom CSS (the user, 2026-11-22), a section of its own
 * after Experimental since 2026-12-14: Import CSS, Export CSS, and Edit
 * custom CSS, which opens a form -- Reset to defaults and Clear change only
 * the field, Cancel closes it, Save applies.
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
    if (edit) {
        prefs.shadowRoot!.querySelector<HTMLButtonElement>('button.custom-css-edit')!.click();
        await prefs.updateComplete;
    }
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
}

afterEach(() => {
    resetCustomCss();
    installCustomCss('');
    document.body.replaceChildren();
});

describe('Advanced settings, Custom CSS', () => {
    it('is the last section, after Experimental: a note, Import, Export, Edit', async () => {
        const { root } = await opened(false);
        const cards = [...root.querySelectorAll('.card')];
        const c = root.querySelector('.card.custom-css')!;
        expect(cards.at(-1)).toBe(c);
        expect(cards.at(-2)!.classList.contains('experimental')).toBe(true);
        const rows = [...c.querySelectorAll('.custom-css-warning, .custom-css-import, .custom-css-export, .custom-css-edit')].map((r) => r.className.match(/custom-css-\w+/)![0]);
        expect(rows).toEqual(['custom-css-warning', 'custom-css-import', 'custom-css-export', 'custom-css-edit']);
        expect(c.querySelector('.custom-css-import .title')!.textContent!.trim()).toBe('Import CSS');
        expect(c.querySelector('.custom-css-export .title')!.textContent!.trim()).toBe('Export CSS');
        const edit = c.querySelector('.custom-css-edit')!;
        expect(edit.querySelector('.title')!.textContent!.trim()).toBe('Edit custom CSS');
        expect(edit.getAttribute('aria-expanded')).toBe('false');
        expect(c.querySelector('textarea.custom-css-text')).toBeNull();
    });

    it('opens a form: the field, then Reset and Clear, then Cancel and Save', async () => {
        const { root } = await opened();
        expect(root.querySelector('.custom-css-edit')!.getAttribute('aria-expanded')).toBe('true');
        const area = root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        expect(area.value).toBe('');
        expect(area.getAttribute('maxlength')).toBe('65536');
        expect(area.getAttribute('spellcheck')).toBe('false');
        const foot = root.querySelector('.css-foot')!;
        expect([...foot.querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Reset to defaults', 'Clear', 'Cancel', 'Save']);
        expect(foot.querySelector('.css-lead')!.contains(foot.querySelector('.css-default'))).toBe(true);
        expect(foot.querySelector('.css-save')!.classList.contains('btn--quiet')).toBe(false);
        expect(foot.querySelector('.css-cancel')!.classList.contains('btn--quiet')).toBe(true);
        // Nothing to save yet.
        expect(root.querySelector<HTMLButtonElement>('.css-save')!.disabled).toBe(true);
    });

    it('applies only on Save, and keeps it', async () => {
        const { prefs, root } = await opened();
        await type(prefs, root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!, '.mine { color: red; }');
        await wait(450);
        expect(sheetText()).toBe('');
        await click(prefs, root, '.css-save');
        expect(sheetText()).toContain('.mine');
        expect(customCss()).toBe('.mine { color: red; }');
        expect(root.adoptedStyleSheets).toContain(customCssSheet());
        expect(root.querySelector('textarea.custom-css-text')).toBeNull();
    });

    it('Cancel closes without applying', async () => {
        const { prefs, root } = await opened();
        await type(prefs, root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!, '.mine { color: red; }');
        await click(prefs, root, '.css-cancel');
        expect(customCss()).toBe('');
        expect(root.querySelector('textarea.custom-css-text')).toBeNull();
        await click(prefs, root, 'button.custom-css-edit');
        expect(root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!.value).toBe('');
    });

    it('Reset to defaults and Clear change the field only, without a confirm', async () => {
        localStorage.setItem('anotherim.custom-css', '.a { color: red; }');
        installCustomCss('');
        const { prefs, root } = await opened();
        const area = () => root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!;
        expect(area().value).toBe('.a { color: red; }');
        await click(prefs, root, '.css-default');
        expect(area().value).toBe(DEFAULT_THEME);
        expect(customCss()).toBe('.a { color: red; }');
        await click(prefs, root, '.css-clear');
        expect(area().value).toBe('');
        expect(customCss()).toBe('.a { color: red; }');
        expect(document.body.innerHTML).not.toContain('aim-confirm');
        await click(prefs, root, '.css-save');
        expect(customCss()).toBe('');
        expect(sheetText()).toBe('');
    });

    it('the default theme saved changes nothing: every line a comment', async () => {
        const { prefs, root } = await opened();
        await click(prefs, root, '.css-default');
        await click(prefs, root, '.css-save');
        expect(customCss()).toBe(DEFAULT_THEME);
        expect(sheetText()).toBe('');
        expect(root.querySelector('.custom-css-removed')).toBeNull();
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
        const { root } = await opened();
        expect(root.querySelector('.custom-css-safe')!.textContent!.trim()).toBe('Off for this start (safe mode).');
        expect(root.querySelector<HTMLTextAreaElement>('textarea.custom-css-text')!.value).toBe('.a { color: red; }');
        expect(sheetText()).toBe('');
    });
});
