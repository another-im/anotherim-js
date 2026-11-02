import type { TemplateResult } from 'lit';
import type { Store } from '../../state/store.js';
import { registerDialogMeta, type DialogMeta, type DialogMode } from '../../state/dialogs.js';

/**
 * What each dialog kind draws. A feature registers its kinds when its module
 * is imported (`sheets/index.ts` imports them all), so `ui.open('kind')` works
 * from anywhere without the shell knowing the kind exists.
 *
 * A renderer gets the props it was opened with, the store, and `close` for
 * this one dialog. It returns the dialog's content, normally an element of
 * the feature's own that is wrapped in an `<aim-sheet>`. The same content is
 * drawn whatever the mode (state/dialogs.ts): a renderer only passes
 * `?inline=${ctx.mode === 'attached'}` to its `<aim-sheet>`, and the host,
 * not the content, decides where the element lives.
 */
export interface SheetContext {
    store: Store;
    close: () => void;
    /** The dialog's stable id, for renderers that key an element by it. */
    id: number;
    /**
     * How the content is drawn: 'modal' over the window (`<aim-overlays>`),
     * 'attached' as a column beside the chat (its `<aim-sheet>` takes
     * `inline`), 'window' in a window of its own with no sheet around it.
     * Absent from a context made before there were modes: read it as 'modal'.
     */
    mode?: DialogMode;
    /** Attached with `follow: 'open-chat'`: the conversation the host resolved, else undefined. */
    subject?: { acc: string; jid: string };
}

export type SheetRenderer = (props: Record<string, unknown>, ctx: SheetContext) => TemplateResult;

const renderers = new Map<string, SheetRenderer>();

/** A kind, what it can be drawn as (state/dialogs.ts `DialogMeta`) and what it draws. */
export function registerDialog(kind: string, meta: DialogMeta, render: SheetRenderer): void {
    registerDialogMeta(kind, meta);
    renderers.set(kind, render);
}

/** A kind that is only ever a sheet over the window: `registerDialog` with the modal surface alone. */
export function registerSheet(kind: string, render: SheetRenderer): void {
    registerDialog(kind, { surfaces: ['modal'] }, render);
}

export function sheetRenderer(kind: string): SheetRenderer | undefined {
    return renderers.get(kind);
}

/** `sheetRenderer` by the newer name: a dialog's renderer, whatever its mode. */
export const dialogRenderer = sheetRenderer;

export function registeredSheets(): string[] {
    return [...renderers.keys()];
}
