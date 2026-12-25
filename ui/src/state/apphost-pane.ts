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
 * The pane and the controller (state/apphost-dock.ts) meet here, by instance.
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

const places = new Map<string, Element>();

/** The element of the pane the app's webview lies over, told by the pane while it is drawn (views/apphost-pane.ts); null as it goes. */
export function setPanePlace(instance: string, el: Element | null): void {
    if (el) places.set(instance, el);
    else places.delete(instance);
}

export function panePlace(instance: string): Element | undefined {
    return places.get(instance);
}
