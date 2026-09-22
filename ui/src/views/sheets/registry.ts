import type { TemplateResult } from 'lit';
import type { Store } from '../../state/store.js';

/**
 * What each sheet kind draws. A feature registers its kinds when its module
 * is imported (`sheets/index.ts` imports them all), so `ui.open('kind')` works
 * from anywhere without the shell knowing the kind exists.
 *
 * A renderer gets the props it was opened with, the store, and `close` for
 * this one sheet. It returns the sheet's content, normally an element of the
 * feature's own that is wrapped in an `<aim-sheet>`.
 */
export interface SheetContext {
    store: Store;
    close: () => void;
    /** The sheet's stable id, for renderers that key an element by it. */
    id: number;
}

export type SheetRenderer = (props: Record<string, unknown>, ctx: SheetContext) => TemplateResult;

const renderers = new Map<string, SheetRenderer>();

export function registerSheet(kind: string, render: SheetRenderer): void {
    renderers.set(kind, render);
}

export function sheetRenderer(kind: string): SheetRenderer | undefined {
    return renderers.get(kind);
}

export function registeredSheets(): string[] {
    return [...renderers.keys()];
}
