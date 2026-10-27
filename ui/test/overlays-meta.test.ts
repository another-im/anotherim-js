// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { html } from 'lit';
import '../src/views/sheet.js';
import type { AimSheet } from '../src/views/sheet.js';
import { registerDialog, registerSheet, sheetRenderer, dialogRenderer, registeredSheets } from '../src/views/sheets/registry.js';
import { dialogMeta } from '../src/state/dialogs.js';
import '../src/views/overlays.js';
import { slotSize, type AimOverlays } from '../src/views/overlays.js';
import type { SheetContext } from '../src/views/sheets/registry.js';
import { seededStore } from './seeded-store.js';

/*
 * The modal host's side of the dialogs (state/dialogs.ts): `<aim-overlays>`
 * draws each sheet with `ctx.mode` 'modal' and the kind's registered card
 * size on its slot, which the kind's own inline size still overrides;
 * `<aim-sheet>`'s `mode` as the other name of `inline`; the registry's
 * `registerDialog` with `registerSheet` as its modal-only shim.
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

const modes: Array<SheetContext['mode']> = [];
registerDialog('om-sized', { surfaces: ['modal'], width: '560px', height: '80%' }, (_p, ctx) => {
    modes.push(ctx.mode);
    return html`<aim-sheet heading="Sized"></aim-sheet>`;
});
registerDialog('om-wide', { surfaces: ['modal'], width: '720px' }, () => html`<aim-sheet heading="Wide"></aim-sheet>`);
registerDialog('om-own', { surfaces: ['modal'], width: '560px' }, () => html`<aim-sheet heading="Own" style="--sheet-width: 300px"></aim-sheet>`);
registerSheet('om-unsized', () => html`<aim-sheet heading="Unsized"></aim-sheet>`);

/**
 * The `--sheet-width` the sheet inherits: the nearest inline one from the
 * sheet up, as the cascade resolves it (happy-dom computes no inherited
 * custom properties; the WebKit smoke measures the real card).
 */
function inherited(el: Element, prop: string): string {
    for (let n: Element | null = el; n; n = n.parentElement) {
        const v = (n as HTMLElement).style?.getPropertyValue(prop);
        if (v) return v.trim();
    }
    return '';
}

async function host() {
    const { store } = await seededStore({ 'ann@another.im': [] });
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    const open = async (kind: string) => {
        store.ui.open(kind);
        await overlays.updateComplete;
        const slot = overlays.shadowRoot!.querySelector<HTMLElement>(`.sheet-slot[data-kind="${kind}"]`)!;
        const el = slot.querySelector('aim-sheet')!;
        await el.updateComplete;
        return { slot, el };
    };
    return { store, overlays, open };
}

describe('<aim-overlays> as the modal host', () => {
    it('writes a kind\'s registered size as custom properties', () => {
        expect(slotSize('om-sized')).toBe('--sheet-width: 560px; --sheet-height: 80%');
        expect(slotSize('om-wide')).toBe('--sheet-width: 720px');
        expect(slotSize('om-unsized')).toBeUndefined();
        expect(slotSize('never-registered')).toBeUndefined();
    });

    it('draws each sheet in modal mode with its size on the slot, which the card reads', async () => {
        const { open } = await host();
        modes.length = 0;
        const { slot, el } = await open('om-sized');
        expect(modes).toEqual(['modal']);
        expect(slot.style.getPropertyValue('--sheet-width')).toBe('560px');
        expect(slot.style.getPropertyValue('--sheet-height')).toBe('80%');
        // Inherited into the sheet, where its card's max-width reads it.
        expect(inherited(el, '--sheet-width')).toBe('560px');
        expect(inherited(el, '--sheet-height')).toBe('80%');
        expect(el.mode).toBe('modal');
    });

    it('sets nothing on the slot of a kind with no size', async () => {
        const { open } = await host();
        const { slot } = await open('om-unsized');
        expect(slot.hasAttribute('style')).toBe(false);
    });

    it('leaves the kind\'s own inline size the winner', async () => {
        const { open } = await host();
        const { slot, el } = await open('om-own');
        expect(slot.style.getPropertyValue('--sheet-width')).toBe('560px');
        expect(inherited(el, '--sheet-width')).toBe('300px');
    });
});
