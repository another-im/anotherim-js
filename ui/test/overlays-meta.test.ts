// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { html } from 'lit';
import '../src/views/sheet.js';
import type { AimSheet } from '../src/views/sheet.js';
import { registerDialog, registerSheet, sheetRenderer, dialogRenderer, registeredSheets } from '../src/views/sheets/registry.js';
import { dialogMeta } from '../src/state/dialogs.js';

/*
 * The modal host's side of the dialogs (state/dialogs.ts): `<aim-sheet>`'s
 * `mode` as the other name of `inline`, and the registry's `registerDialog`
 * with `registerSheet` as its modal-only shim.
 */

afterEach(() => {
    document.body.replaceChildren();
});

async function sheet(attrs: Record<string, string> = {}): Promise<AimSheet> {
    const el = document.createElement('aim-sheet');
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    document.body.append(el);
    await el.updateComplete;
    return el;
}

describe('<aim-sheet> mode', () => {
    it('is modal by default, and says so', async () => {
        const el = await sheet();
        expect(el.mode).toBe('modal');
        expect(el.inline).toBe(false);
        expect(el.getAttribute('mode')).toBe('modal');
        expect(el.shadowRoot!.querySelector('.card')!.getAttribute('role')).toBe('dialog');
    });

    it('takes mode="attached" as inline', async () => {
        const el = await sheet({ mode: 'attached' });
        expect(el.inline).toBe(true);
        expect(el.hasAttribute('inline')).toBe(true);
        expect(el.shadowRoot!.querySelector('.card')!.getAttribute('role')).toBe('complementary');
    });

    it('follows inline, and inline follows it', async () => {
        const el = await sheet({ inline: '' });
        expect(el.mode).toBe('attached');
        expect(el.getAttribute('mode')).toBe('attached');
        el.inline = false;
        await el.updateComplete;
        expect(el.getAttribute('mode')).toBe('modal');
        el.mode = 'attached';
        await el.updateComplete;
        expect(el.hasAttribute('inline')).toBe(true);
        expect(el.getAttribute('mode')).toBe('attached');
    });
});

describe('the registry', () => {
    it('registers a dialog with its meta and its renderer', () => {
        const render = () => html`<p>x</p>`;
        registerDialog('om-test-attached', { surfaces: ['modal', 'attached'], slot: 'details', width: '560px' }, render);
        expect(sheetRenderer('om-test-attached')).toBe(render);
        expect(dialogRenderer('om-test-attached')).toBe(render);
        expect(dialogMeta('om-test-attached')).toMatchObject({ slot: 'details', width: '560px' });
        expect(registeredSheets()).toContain('om-test-attached');
    });

    it('keeps registerSheet as a modal-only dialog', () => {
        registerSheet('om-test-plain', () => html``);
        expect(dialogMeta('om-test-plain')).toEqual({ surfaces: ['modal'] });
        expect(registeredSheets()).toContain('om-test-plain');
    });
});
