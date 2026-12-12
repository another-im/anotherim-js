import type { UiState } from './ui.js';

/*
 * An app in the side pane (docs/webxdc.md "Where it opens"): beside the
 * chat as the profile and the members list are, the whole window on a
 * phone or a narrow one. The pane (views/apphost-pane.ts) draws the header
 * -- the app's icon and name, who sent it, its source code, Detach where
 * the app can have a window of its own, close -- and either the chrome
 * itself (a browser tab: `direct`) or an empty place the desktop shell lays
 * the app's own webview over (`apphost_place`).
 *
 * The pane and the controller (state/webxdc.ts) meet here, by instance.
 */

export interface PaneRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** What the pane of one instance draws, and what its buttons do. */
export interface PaneModel {
    instance: string;
    title: string;
    /** "from Pavel", "Sent by you". */
    from: string;
    /** A data: URL, '' for none. */
    icon: string;
    /** The source code address, '' for none. */
    source: string;
    /** `direct`: the pane holds the chrome (its direct link label in `label`); `place`: a native webview lies over it. */
    holds: 'direct' | 'place';
    /** The direct link's label, once open. */
    label: string;
    /** The app can move to a window of its own (the desktop shell). */
    detachable: boolean;
    /** The pane's rectangle in the page, or null when it is gone from view. */
    rect(r: PaneRect | null): void;
    detach(): void;
    openSource(): void;
}

const panes = new Map<string, PaneModel>();
const listeners = new Set<(instance: string) => void>();

export function paneModel(instance: string): PaneModel | undefined {
    return panes.get(instance);
}

export function setPaneModel(m: PaneModel): void {
    panes.set(m.instance, m);
    for (const fn of [...listeners]) fn(m.instance);
}

export function dropPaneModel(instance: string): void {
    panes.delete(instance);
    for (const fn of [...listeners]) fn(instance);
}

export function onPaneModel(fn: (instance: string) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** Whether the pane of `instance` is up, beside the chat or over the window. */
export function paneUp(state: UiState, instance: string): boolean {
    return state.attached.some((a) => a.kind === 'apphost' && a.props.instance === instance) || state.sheets.some((s) => s.kind === 'apphost' && s.props.instance === instance);
}

/** Where the toast draws (views/overlays.ts `.toast`: 24 px off the bottom, centred), as a band generous enough for two lines. */
function toastBand(win: { width: number; height: number }): PaneRect {
    const width = Math.min(640, win.width);
    return { x: (win.width - width) / 2, y: win.height - 120, width, height: 120 };
}

function meets(a: PaneRect, b: PaneRect): boolean {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Whether the native webview laid over the pane may show: never while
 * anything of the page would be under it, since a native layer covers the
 * page whatever its z-index -- a menu, a question, the shell's own modal,
 * any sheet over the window other than the pane itself (or above it, when
 * the pane is that sheet: the media viewer, a confirmation), or a toast
 * where it meets the pane. The one place that decides it.
 */
export function paneVisible(state: UiState, instance: string, rect: PaneRect, win: { width: number; height: number }, shellModal = false): boolean {
    if (rect.width < 1 || rect.height < 1) return false;
    if (state.menu || state.dialog || shellModal) return false;
    const mine = state.sheets.findIndex((s) => s.kind === 'apphost' && s.props.instance === instance);
    // As a column: any sheet over the window covers part of the page. As a
    // sheet: those opened after it are over it.
    const over = mine < 0 ? state.sheets : state.sheets.slice(mine + 1);
    if (over.length) return false;
    if (state.toast && meets(rect, toastBand(win))) return false;
    return true;
}
