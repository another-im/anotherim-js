import type { Box } from '../state/scale.js';
import { PHONE_QUERY } from '../state/dialogs.js';

/*
 * The popup menu's cascading submenus (overlays.ts): on a desktop an item
 * with `more` (Pin…, Account ›, Move to workspace ›, Notifications ›) opens
 * its items in a second menu beside it, on hover after a short wait, on a
 * click and on Right; Left and Esc close just that one. On a phone or a
 * touch screen the items are drawn in the menu's own place with a Back
 * row atop, as before. These are the pure parts: which way the page goes,
 * where the submenu sits, and whether the pointer is on its way to it.
 */

/** How long the pointer rests on an item before its submenu opens, or the open one closes for another item. */
export const HOVER_OPEN_MS = 180;
/** How long the pointer may cross other items on its way to the open submenu before they take over. */
export const HOVER_GRACE_MS = 400;

/** Whether menus cascade here: not on a phone's width (720 px and under) nor where the main pointer is a finger. */
export function cascades(): boolean {
    if (typeof matchMedia !== 'function') return true;
    return !matchMedia(PHONE_QUERY).matches && !matchMedia('(pointer: coarse)').matches;
}

/**
 * Where a submenu `size` big goes beside its parent `item` in the `menu`
 * (window pixels), inside `bounds` with `margin` to spare, as the `left`/`top`
 * of a fixed box in CSS pixels (`k` per window pixel): at the menu's end
 * (its right, its left in a right-to-left page), overlapping the edge by
 * `overlap`; flipped to the other side when it does not fit there, on the
 * side with more room when it fits neither; its first item level with the
 * parent (`pad`, the menu's own top padding), pushed up from the bottom.
 */
export function placeSubmenu(
    item: Box,
    menu: Box,
    size: { width: number; height: number },
    bounds: Box,
    o: { k?: number; rtl?: boolean; margin?: number; overlap?: number; pad?: number } = {},
): { left: number; top: number; side: 'right' | 'left' } {
    const { k = 1, rtl = false, margin = 8, overlap = 2, pad = 6 } = o;
    const right = menu.right - overlap;
    const left = menu.left + overlap - size.width;
    const fitsRight = right + size.width <= bounds.right - margin;
    const fitsLeft = left >= bounds.left + margin;
    let side: 'right' | 'left';
    if (rtl) side = fitsLeft || !fitsRight ? 'left' : 'right';
    else side = fitsRight || !fitsLeft ? 'right' : 'left';
    if (!fitsRight && !fitsLeft) side = bounds.right - menu.right >= menu.left - bounds.left ? 'right' : 'left';
    let x = side === 'right' ? right : left;
    x = Math.max(bounds.left + margin, Math.min(x, bounds.right - size.width - margin));
    const y = Math.max(bounds.top + margin, Math.min(item.top - pad, bounds.bottom - size.height - margin));
    return { left: (x - bounds.left) * k, top: (y - bounds.top) * k, side };
}

/**
 * Whether the pointer, gone from `from` to `to`, is on its way to the
 * submenu `sub` on its `side`: `to` inside the triangle from `from` to the
 * submenu's near edge (a little slack at its corners). While it is, the
 * items it crosses do not close the submenu at once.
 */
export function aiming(from: { x: number; y: number }, to: { x: number; y: number }, sub: Box, side: 'right' | 'left', slack = 4): boolean {
    const edge = side === 'right' ? sub.left : sub.right;
    const a = { x: edge, y: sub.top - slack };
    const b = { x: edge, y: sub.bottom + slack };
    const cross = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    const d1 = cross(from, a, to);
    const d2 = cross(a, b, to);
    const d3 = cross(b, from, to);
    const neg = d1 < 0 || d2 < 0 || d3 < 0;
    const pos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(neg && pos);
}
