import type { TemplateResult } from 'lit';
import type { AppState, Store } from '../state/store.js';

/**
 * Whole-window layers a feature lays over the shell, drawn by
 * `<aim-app-shell>` in the order they were registered: the Estonian
 * edition's welcome screen is one (`eesti/welcome.ts`). The shell knows the
 * list exists and nothing about what is in it, as with sheets and menus.
 *
 * A layer is drawn in front of the storage gate as well as the panes, and
 * decides for itself when it has nothing to show -- returning `null`, which
 * is what every layer of the plain edition does.
 */
export interface ShellLayerContext {
    store: Store;
    state: AppState;
    /** The rail's "+": the JID and password sheet, which the shell owns. */
    openAddAccount: () => void;
}

export type ShellLayer = (ctx: ShellLayerContext) => TemplateResult | null;

const layers: ShellLayer[] = [];

export function registerShellLayer(layer: ShellLayer): void {
    layers.push(layer);
}

/** What every layer draws now, for the shell's template. */
export function shellLayers(ctx: ShellLayerContext): TemplateResult[] {
    const out: TemplateResult[] = [];
    for (const layer of layers) {
        try {
            const t = layer(ctx);
            if (t) out.push(t);
        } catch (err) {
            console.error('anotherim: a shell layer threw', err);
        }
    }
    return out;
}
