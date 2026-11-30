// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AimSheet } from '../src/views/sheet.js';
import { dialogKindOf } from '../src/views/sheet.js';
import { SHEET_MIN_WIDTH, keepColumnWidth, keepSheetSize, keptColumnWidth, keptSheetSize } from '../src/state/sizes.js';
import '../src/views/sheet.js';

/*
 * A dialog's card on a desktop window is resizable (views/sheet.ts): its
 * edges and corners drag, the card centred so it grows by twice the
 * pointer's way; the corner takes the arrow keys; the size is kept per
 * dialog kind (state/sizes.ts) and a double-click forgets it. A column
 * beside the chat, the media viewer's stage and the whole-window sheet
 * have no grips.
 */

function wide(on: boolean) {
    window.matchMedia = ((q: string) => ({ matches: !on && q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
}

/** A sheet in an overlay slot of `kind`, its card laid out at w × h (happy-dom lays nothing out). */
async function sheet(kind = 'contacts', w = 480, h = 400, attrs: Record<string, string> = {}) {
    const slot = document.createElement('div');
    slot.className = 'sheet-slot';
    slot.dataset.kind = kind;
    const el = document.createElement('aim-sheet') as AimSheet;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    slot.appendChild(el);
    document.body.appendChild(slot);
    await el.updateComplete;
    Object.defineProperty(el, 'clientWidth', { value: 1200, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: 900, configurable: true });
    const card = el.shadowRoot!.querySelector<HTMLElement>('.card')!;
    Object.defineProperty(card, 'offsetWidth', { get: () => parseFloat(card.style.getPropertyValue('--sheet-width')) || w, configurable: true });
    Object.defineProperty(card, 'offsetHeight', { get: () => parseFloat(card.style.getPropertyValue('--sheet-height')) || h, configurable: true });
    return { el, card };
}

const grip = (el: AimSheet, name: string) => el.shadowRoot!.querySelector<HTMLElement>(`.grip.${name}`);

function pointer(type: string, clientX: number, clientY: number) {
    const e = new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true });
    Object.defineProperty(e, 'pointerId', { value: 3 });
    return e;
}

beforeEach(() => {
    localStorage.clear();
    wide(true);
});
afterEach(() => document.body.replaceChildren());

describe('kept sizes', () => {
    it('keeps a card per kind and a column per key, and forgets them', () => {
        keepSheetSize('contacts', { w: 600.4 });
        keepColumnWidth('details', 410);
        expect(keptSheetSize('contacts')).toEqual({ w: 600 });
        expect(keptSheetSize('disco')).toBeNull();
        expect(keptColumnWidth('details')).toBe(410);
        keepSheetSize('contacts', null);
        keepColumnWidth('details', null);
        expect(keptSheetSize('contacts')).toBeNull();
        expect(keptColumnWidth('details')).toBe(0);
    });

    it('reads nothing from a broken entry', () => {
        localStorage.setItem('anotherim.sheetSizes', '{"contacts":{"w":"x","h":-3}}');
        localStorage.setItem('anotherim.columnWidths', '[1]');
        expect(keptSheetSize('contacts')).toBeNull();
        expect(keptColumnWidth('details')).toBe(0);
    });
});

describe('a resizable card', () => {
    it('finds its kind through the boxes around it', async () => {
        const { el } = await sheet('disco');
        expect(dialogKindOf(el)).toBe('disco');
        expect(dialogKindOf(document.body)).toBe('');
    });

    it('grows by twice the way an edge is dragged, and keeps the size for its kind', async () => {
        const { el, card } = await sheet('contacts', 480, 400);
        const e = grip(el, 'e')!;
        e.dispatchEvent(pointer('pointerdown', 700, 300));
        expect(el.classList.contains('resizing')).toBe(true);
        e.dispatchEvent(pointer('pointermove', 750, 300));
        await el.updateComplete;
        expect(card.style.getPropertyValue('--sheet-width')).toBe('580px');
        expect(card.style.getPropertyValue('--sheet-height')).toBe('');
        e.dispatchEvent(pointer('pointerup', 760, 300));
        await el.updateComplete;
        expect(el.classList.contains('resizing')).toBe(false);
        expect(keptSheetSize('contacts')).toEqual({ w: 600 });
    });

    it('keeps within the window and the smallest card', async () => {
        const { el } = await sheet('contacts', 480, 400);
        const nw = grip(el, 'nw')!;
        nw.dispatchEvent(pointer('pointerdown', 400, 300));
        nw.dispatchEvent(pointer('pointerup', 0, 0));
        // 800px wider, 600px taller: held at the room the scrim leaves.
        expect(keptSheetSize('contacts')).toEqual({ w: 1152, h: 852 });
        nw.dispatchEvent(pointer('pointerdown', 0, 0));
        nw.dispatchEvent(pointer('pointerup', 900, 900));
        expect(keptSheetSize('contacts')!.w).toBe(SHEET_MIN_WIDTH);
    });

    it("comes back at its kind's kept size, and a double-click gives the kind's own back", async () => {
        keepSheetSize('contact-info', { w: 640, h: 500 });
        const { el, card } = await sheet('contact-info');
        expect(card.style.getPropertyValue('--sheet-width')).toBe('640px');
        expect(card.style.getPropertyValue('--sheet-height')).toBe('500px');
        grip(el, 's')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await el.updateComplete;
        expect(card.style.getPropertyValue('--sheet-width')).toBe('');
        expect(keptSheetSize('contact-info')).toBeNull();
    });

    it('takes the arrow keys on its corner', async () => {
        const { el } = await sheet('disco', 480, 400);
        const se = grip(el, 'se')!;
        expect(se.tabIndex).toBe(-1);
        expect(se.getAttribute('title')).toBe('Resize the dialog');
        se.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        se.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        expect(keptSheetSize('disco')).toEqual({ w: 512, h: 368 });
    });

    it('a sheet the shell draws is kept by its size-key', async () => {
        const el = document.createElement('aim-sheet') as AimSheet;
        el.sizeKey = 'add-account';
        document.body.appendChild(el);
        await el.updateComplete;
        const card = el.shadowRoot!.querySelector<HTMLElement>('.card')!;
        Object.defineProperty(card, 'offsetWidth', { value: 480 });
        Object.defineProperty(card, 'offsetHeight', { value: 400 });
        grip(el, 'se')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(keptSheetSize('add-account')).toEqual({ w: 512 });
    });
});

describe('no grips', () => {
    it('beside the chat, on the stage, or as the whole window', async () => {
        const inline = await sheet('contacts', 480, 400, { inline: '' });
        expect(grip(inline.el, 'se')).toBeNull();
        const stage = await sheet('media', 480, 400, { stage: '' });
        expect(grip(stage.el, 'se')).toBeNull();
        wide(false);
        keepSheetSize('contacts', { w: 700 });
        const narrow = await sheet('contacts');
        expect(grip(narrow.el, 'se')).toBeNull();
        expect(narrow.card.style.getPropertyValue('--sheet-width')).toBe('');
    });
});
