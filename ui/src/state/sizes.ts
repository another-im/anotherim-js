import { localJson, localSetJson } from './local.js';

/*
 * The sizes the reader dragged a dialog's card and the columns to, kept
 * per browser as the chat list's width is (views/pane-divider.ts): they
 * are about this screen, not the account. A dialog's card is kept by its
 * kind (`contacts`, `contact-info`, `preferences`...), a column by its
 * place (`details`, `members`, a companion's kind) and the drawer as
 * `drawer`. A double-click on the edge forgets it, and the kind's own
 * size comes back.
 */

const SHEETS = 'anotherim.sheetSizes';
const COLUMNS = 'anotherim.columnWidths';

/** The smallest card a drag leaves, in CSS pixels (the window's room permitting). */
export const SHEET_MIN_WIDTH = 320;
export const SHEET_MIN_HEIGHT = 240;

/** A card's size as dragged: an axis never dragged is left to the kind. */
export interface SheetSize {
    w?: number;
    h?: number;
}

function kept(key: string): Record<string, unknown> {
    const v = localJson(key);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function px(v: unknown): number | undefined {
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined;
}

/** The size the card of `kind` was last dragged to, null for none. */
export function keptSheetSize(kind: string): SheetSize | null {
    if (!kind) return null;
    const v = kept(SHEETS)[kind];
    if (!v || typeof v !== 'object') return null;
    const { w, h } = v as Record<string, unknown>;
    const size: SheetSize = {};
    if (px(w)) size.w = px(w);
    if (px(h)) size.h = px(h);
    return size.w || size.h ? size : null;
}

/** Keep the card's size for `kind`; null forgets it. */
export function keepSheetSize(kind: string, size: SheetSize | null): void {
    if (!kind) return;
    const all = kept(SHEETS);
    if (size && (size.w || size.h)) all[kind] = size;
    else delete all[kind];
    localSetJson(SHEETS, all);
}

/** The width the column (or the drawer) `key` was last dragged to; 0 for none. */
export function keptColumnWidth(key: string): number {
    return px(kept(COLUMNS)[key]) ?? 0;
}

/** Keep the column's width; 0 or null forgets it. */
export function keepColumnWidth(key: string, width: number | null): void {
    const all = kept(COLUMNS);
    const w = px(width);
    if (w) all[key] = w;
    else delete all[key];
    localSetJson(COLUMNS, all);
}
