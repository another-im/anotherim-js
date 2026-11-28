// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '../src/state/ui.js';
import { Ui } from '../src/state/ui.js';
import { HOVER_GRACE_MS, HOVER_OPEN_MS, aiming, cascades, placeSubmenu } from '../src/views/submenu.js';
import '../src/views/avatar.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { seededStore } from './seeded-store.js';

/*
 * The popup menu's cascading submenus (the user, 2026-11-28): on a desktop
 * an item with `more` (Pin…, Account ›, Move to workspace ›) opens its items
 * beside it -- on hover after a short wait, on a click, on Right --, the
 * parent item marked while it is open, Left and Esc closing just the
 * submenu; flipped to the menu's other side where the window has no room.
 * A phone (720 px and under, or a finger as the pointer) keeps the items in
 * the menu's own place with Back atop.
 */

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
const WINDOW = box(0, 0, 1000, 700);

function media(phone: boolean, coarse = false) {
    vi.stubGlobal('matchMedia', (q: string) => ({
        matches: q.includes('max-width') ? phone : q.includes('coarse') ? coarse : false,
        media: q,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
    }));
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('where a submenu goes (placeSubmenu)', () => {
    const size = { width: 200, height: 120 };

    it("opens at the menu's right edge, its first item level with the parent", () => {
        const p = placeSubmenu(box(100, 140, 220, 36), box(100, 100, 220, 300), size, WINDOW);
        expect(p).toEqual({ left: 318, top: 134, side: 'right' });
    });

    it('flips to the left where the window has no room on the right', () => {
        const p = placeSubmenu(box(700, 140, 220, 36), box(700, 100, 220, 300), size, WINDOW);
        expect(p.side).toBe('left');
        expect(p.left).toBe(502);
    });

    it("opens to the left first in a right-to-left page, the right when the left has no room", () => {
        expect(placeSubmenu(box(400, 140, 220, 36), box(400, 100, 220, 300), size, WINDOW, { rtl: true }).side).toBe('left');
        expect(placeSubmenu(box(20, 140, 220, 36), box(20, 100, 220, 300), size, WINDOW, { rtl: true }).side).toBe('right');
    });

    it('stays inside the window: pushed up from the bottom, and on the roomier side when neither fits', () => {
        const low = placeSubmenu(box(100, 640, 220, 36), box(100, 300, 220, 380), size, WINDOW);
        expect(low.top).toBe(700 - 120 - 8);
        const wide = placeSubmenu(box(300, 140, 500, 36), box(300, 100, 500, 300), { width: 400, height: 120 }, WINDOW);
        expect(wide.side).toBe('left');
        expect(wide.left).toBeGreaterThanOrEqual(8);
        expect(wide.left + 400).toBeLessThanOrEqual(1000 - 8);
    });

    it('gives CSS pixels for a zoomed page', () => {
        const p = placeSubmenu(box(100, 140, 220, 36), box(100, 100, 220, 300), size, WINDOW, { k: 2 });
        expect(p).toEqual({ left: 636, top: 268, side: 'right' });
    });
});

describe("the pointer's way to the open submenu (aiming)", () => {
    const sub = box(320, 100, 200, 200);

    it('is on its way while it moves into the triangle towards the near edge', () => {
        expect(aiming({ x: 200, y: 150 }, { x: 230, y: 165 }, sub, 'right')).toBe(true);
        expect(aiming({ x: 200, y: 150 }, { x: 260, y: 130 }, sub, 'right')).toBe(true);
    });

    it('is not when it moves down the menu, or away from the submenu', () => {
        expect(aiming({ x: 200, y: 150 }, { x: 200, y: 200 }, sub, 'right')).toBe(false);
        expect(aiming({ x: 200, y: 150 }, { x: 170, y: 150 }, sub, 'right')).toBe(false);
    });

    it('looks to the left edge of a submenu on the left', () => {
        const left = box(0, 100, 200, 200);
        expect(aiming({ x: 300, y: 150 }, { x: 260, y: 160 }, left, 'left')).toBe(true);
        expect(aiming({ x: 300, y: 150 }, { x: 340, y: 160 }, left, 'left')).toBe(false);
    });
});

describe('cascades', () => {
    it('on a desktop, not on a phone width nor with a finger', () => {
        media(false);
        expect(cascades()).toBe(true);
        media(true);
        expect(cascades()).toBe(false);
        media(false, true);
        expect(cascades()).toBe(false);
    });
});

/** A parent menu: Copy, then Pin… whose run draws Back + its choices in the menu's place (as pinned-bar.ts does). */
function pinMenu(ui: Ui, ran: string[]) {
    const choices: MenuItem[] = [
        { label: 'Pin for me', icon: 'pushPin', run: () => ran.push('me') },
        { label: 'Pin for both', icon: 'pushPin', run: () => ran.push('both') },
    ];
    const items: MenuItem[] = [
        { label: 'Copy', icon: 'contentCopy', run: () => ran.push('copy') },
        {
            label: 'Pin…',
            icon: 'pushPin',
            more: true,
            stay: true,
            run: () => {
                const menu = ui.state.menu!;
                ui.menu({ x: menu.x, y: menu.y, items: [{ label: 'Back', back: true, run: () => ui.menu(menu) }, ...choices] });
            },
        },
        { label: 'Delete', icon: 'trash', danger: true, run: () => ran.push('delete') },
    ];
    return items;
}

describe('the submenu in the menu state (Ui)', () => {
    it("opens what the item's run draws, without its Back row, and leaves the menu's own items as they were", () => {
        const ui = new Ui();
        const ran: string[] = [];
        ui.menu({ x: 10, y: 20, items: pinMenu(ui, ran) });
        const before = ui.state.menu!.items;
        expect(ui.openSubmenu(1)).toBe(true);
        const m = ui.state.menu!;
        expect(m.items).toBe(before);
        expect(m.child!.index).toBe(1);
        expect(m.child!.items.map((i) => i.label)).toEqual(['Pin for me', 'Pin for both']);
        ui.closeSubmenu();
        expect(ui.state.menu!.child).toBeUndefined();
        expect(ui.state.menu!.items).toBe(before);
    });

    it('opens nothing for a plain item, a disabled one, or one whose run draws no menu', () => {
        const ui = new Ui();
        const sheet = vi.fn();
        ui.menu({
            x: 0,
            y: 0,
            items: [
                { label: 'Copy', run: () => undefined },
                { label: 'Off', more: true, disabled: true, run: () => ui.menu({ x: 0, y: 0, items: [{ label: 'x', run: () => undefined }] }) },
                { label: 'Sheet', more: true, run: sheet },
            ],
        });
        expect(ui.openSubmenu(0)).toBe(false);
        expect(ui.openSubmenu(1)).toBe(false);
        expect(ui.openSubmenu(2)).toBe(false);
        expect(sheet).toHaveBeenCalledOnce();
        expect(ui.state.menu!.child).toBeUndefined();
    });

    it('a pick in it closes the whole menu and runs; one that stays draws the submenu again', () => {
        const ui = new Ui();
        const ran: string[] = [];
        ui.menu({ x: 0, y: 0, items: pinMenu(ui, ran) });
        ui.openSubmenu(1);
        ui.pickInSubmenu(ui.state.menu!.child!.items[1]!);
        expect(ran).toEqual(['both']);
        expect(ui.state.menu).toBeNull();
        // A tick that stays (Move to workspace ›): its redraw is the submenu's.
        let on = false;
        const tick = (): MenuItem[] => [{ label: 'Work', toggle: true, checked: on, stay: true, run: () => ((on = !on), ui.menu({ x: 0, y: 0, items: tick() })) }];
        ui.menu({ x: 0, y: 0, items: [{ label: 'Move to workspace', more: true, stay: true, run: () => ui.menu({ x: 0, y: 0, items: tick() }) }] });
        ui.openSubmenu(0);
        ui.pickInSubmenu(ui.state.menu!.child!.items[0]!);
        expect(ui.state.menu!.items.map((i) => i.label)).toEqual(['Move to workspace']);
        expect(ui.state.menu!.child!.items[0]!.checked).toBe(true);
    });
});

async function mounted() {
    const { store } = await seededStore({ 'ann@another.im': [] });
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    const root = overlays.shadowRoot!;
    const ran: string[] = [];
    store.ui.menu({ x: 10, y: 20, items: pinMenu(store.ui, ran) });
    await overlays.updateComplete;
    const rootItems = () => [...root.querySelectorAll<HTMLButtonElement>('.menu:not(.submenu) button.item')];
    const sub = () => root.querySelector<HTMLElement>('.menu.submenu');
    const subItems = () => [...root.querySelectorAll<HTMLButtonElement>('.menu.submenu button.item')];
    const key = async (k: string) => {
        root.querySelector('.menu-scrim')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        await overlays.updateComplete;
    };
    const move = (el: Element, pointerType = 'mouse') => el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, composed: true, pointerType, clientX: 50, clientY: 50 }));
    const settle = async () => {
        await overlays.updateComplete;
        await overlays.updateComplete;
    };
    return { store, overlays, root, ran, rootItems, sub, subItems, key, move, settle };
}

describe('the popup menu on a desktop', () => {
    beforeEach(() => media(false));

    it("opens the submenu beside its item on a click, the item marked and expanded, the menu's own items kept", async () => {
        const { rootItems, sub, subItems, settle, store } = await mounted();
        const pin = rootItems()[1]!;
        expect(pin.getAttribute('aria-haspopup')).toBe('menu');
        expect(pin.getAttribute('aria-expanded')).toBe('false');
        pin.click();
        await settle();
        expect(sub()).not.toBeNull();
        expect(sub()!.getAttribute('role')).toBe('menu');
        expect(sub()!.getAttribute('aria-label')).toBe('Pin…');
        expect(subItems().map((b) => b.querySelector('.label')!.textContent)).toEqual(['Pin for me', 'Pin for both']);
        expect(rootItems().map((b) => b.querySelector('.label')!.textContent)).toEqual(['Copy', 'Pin…', 'Delete']);
        expect(rootItems()[1]!.classList.contains('open')).toBe(true);
        expect(rootItems()[1]!.getAttribute('aria-expanded')).toBe('true');
        expect(store.ui.state.menu!.child!.index).toBe(1);
    });

    it('a pick in the submenu runs it and closes the menu', async () => {
        const { rootItems, subItems, settle, store, ran } = await mounted();
        rootItems()[1]!.click();
        await settle();
        subItems()[1]!.click();
        await settle();
        expect(ran).toEqual(['both']);
        expect(store.ui.state.menu).toBeNull();
    });

    it('Right opens it with the focus on its first item; Left and Esc close just the submenu, the focus back on its item', async () => {
        const { root, rootItems, sub, subItems, key, settle, store } = await mounted();
        rootItems()[1]!.focus();
        await key('ArrowRight');
        await settle();
        expect(sub()).not.toBeNull();
        expect(root.activeElement).toBe(subItems()[0]);
        await key('ArrowDown');
        expect(root.activeElement).toBe(subItems()[1]);
        await key('ArrowLeft');
        await settle();
        expect(sub()).toBeNull();
        expect(store.ui.state.menu).not.toBeNull();
        expect(root.activeElement).toBe(rootItems()[1]);
        await key('ArrowRight');
        await settle();
        expect(sub()).not.toBeNull();
        await key('Escape');
        await settle();
        expect(sub()).toBeNull();
        expect(store.ui.state.menu).not.toBeNull();
        await key('Escape');
        expect(store.ui.state.menu).toBeNull();
    });

    it('opens on a mouse resting on the item, and closes when it rests on another; never on a finger', async () => {
        const { rootItems, sub, move, settle, store } = await mounted();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        move(rootItems()[1]!, 'touch');
        await vi.advanceTimersByTimeAsync(HOVER_GRACE_MS + 50);
        expect(store.ui.state.menu!.child).toBeUndefined();
        move(rootItems()[1]!);
        await vi.advanceTimersByTimeAsync(HOVER_OPEN_MS - 50);
        expect(store.ui.state.menu!.child).toBeUndefined();
        await vi.advanceTimersByTimeAsync(100);
        await settle();
        expect(sub()).not.toBeNull();
        move(rootItems()[2]!);
        await vi.advanceTimersByTimeAsync(HOVER_GRACE_MS + 50);
        await settle();
        expect(sub()).toBeNull();
        expect(store.ui.state.menu).not.toBeNull();
    });
});

describe('the popup menu on a phone', () => {
    it('draws the items in the menu’s own place with Back atop, as before', async () => {
        media(true);
        const { rootItems, sub, settle, store } = await mounted();
        expect(rootItems()[1]!.hasAttribute('aria-expanded')).toBe(false);
        rootItems()[1]!.click();
        await settle();
        expect(sub()).toBeNull();
        expect(store.ui.state.menu!.child).toBeUndefined();
        expect(rootItems().map((b) => b.querySelector('.label')!.textContent)).toEqual(['Back', 'Pin for me', 'Pin for both']);
    });
});
