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

/*
 * Under `zoom` there are two kinds of pixel. A box's rect, a pointer's
 * clientX/Y and innerWidth/innerHeight are window pixels; the lengths a style
 * sets (`left: 40px`, `--list-width`) are the zoomed element's own, drawn
 * `zoom` times as large. And engines disagree about the units in between:
 * Chromium (the Android WebView, Chrome) scales 100vh and 100vw by the zoom
 * like any other length, so at 125% a box 100dvh tall is a quarter taller
 * than the window, where WebKitGTK reads them as the window. Hence the rule
 * the views keep: nothing the size of the window is sized in viewport units
 * (a fixed box with `inset: 0`, and percentages of it, are the window in
 * every engine), and
 * JS that turns window pixels into a style measures the ratio rather than
 * assuming one.
 */

/** CSS pixels per window pixel inside `el` (1 unless zoomed): its own size over its drawn size. */
export function cssPerWindowPx(el: HTMLElement): number {
    const drawn = el.getBoundingClientRect().width;
    return drawn > 0 && el.offsetWidth > 0 ? el.offsetWidth / drawn : 1;
}

export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/**
 * Where a box `width`×`height` (window pixels) that opens at the point `at`
 * goes so it stays `margin` clear of the edges of `bounds` (the window, as a
 * fixed `inset: 0` element's rect says it) -- pushed back in from the right
 * and the bottom, never out past the left and the top -- as the `left`/`top`
 * of a fixed box, in its CSS pixels (`k` of them per window pixel).
 */
export function placeInside(
    at: { x: number; y: number },
    size: { width: number; height: number },
    bounds: Box,
    k: number,
    margin = 8,
): { left: number; top: number } {
    const x = Math.max(bounds.left + margin, Math.min(at.x, bounds.right - size.width - margin));
    const y = Math.max(bounds.top + margin, Math.min(at.y, bounds.bottom - size.height - margin));
    return { left: (x - bounds.left) * k, top: (y - bounds.top) * k };
}
