/**
 * The interface scale (the user's ask, 2026-09-29): the whole page drawn at
 * 75, 100, 125 or 150 per cent, a row on the Appearance card. The views size
 * themselves in CSS pixels, not in rems, so a root font size would move the
 * words and leave the boxes; `zoom` on <html> moves everything at once, the
 * way a browser's own zoom does, and every engine this client runs in
 * (WebKitGTK under Tauri, the Android WebView, Firefox since 126) has it.
 *
 * Kept in this browser's localStorage beside the palette pick, for the same
 * reason: how big things are drawn is this screen's, and two browsers on
 * one profile are two screens.
 */

/** The steps, in per cent. */
export const SCALES = [75, 100, 125, 150] as const;
export type Scale = (typeof SCALES)[number];

export const DEFAULT_SCALE: Scale = 100;

export const SCALE_KEY = 'anotherim.scale';

const listeners = new Set<() => void>();

let chosen: Scale | null = null;
let loaded = false;

/** The scale a stored value means, or nothing for one that is not a step. */
export function scaleNamed(v: string | null): Scale | null {
    if (!v) return null;
    const n = Number(v);
    return (SCALES as readonly number[]).includes(n) ? (n as Scale) : null;
}

function load(): void {
    if (loaded) return;
    loaded = true;
    try {
        chosen = scaleNamed(localStorage.getItem(SCALE_KEY));
    } catch {
        // Storage blocked (a private window, a sandboxed frame): the default.
        chosen = null;
    }
}

function store(v: Scale | null): void {
    try {
        if (v === null) localStorage.removeItem(SCALE_KEY);
        else localStorage.setItem(SCALE_KEY, String(v));
    } catch {
        // Not kept, but still applied for this page's life.
    }
}

/** The scale in force, in per cent. */
export function currentScale(): Scale {
    load();
    return chosen ?? DEFAULT_SCALE;
}

/** Put the scale in force on <html>; the default leaves no style behind. */
export function applyScale(): void {
    const s = currentScale();
    const root = document.documentElement.style as CSSStyleDeclaration & { zoom?: string };
    root.zoom = s === DEFAULT_SCALE ? '' : String(s / 100);
    for (const fn of [...listeners]) fn();
}

/** A step out of `SCALES`; the default clears the key rather than writing it. */
export function chooseScale(s: Scale): void {
    load();
    if (!SCALES.includes(s)) return;
    if (s === chosen || (chosen === null && s === DEFAULT_SCALE)) return;
    chosen = s === DEFAULT_SCALE ? null : s;
    store(chosen);
    applyScale();
}

export function onScaleChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}
