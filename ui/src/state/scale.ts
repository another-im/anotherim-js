/**
 * The interface scale (the user's ask, 2026-09-29): the whole page drawn at
 * 85, 100, 125 or 150 per cent, a row on the Appearance card. The views size
 * themselves in CSS pixels, not in rems, so a root font size would move the
 * words and leave the boxes; `zoom` on <html> moves everything at once, the
 * way a browser's own zoom does, and every engine this client runs in
 * (WebKitGTK under Tauri, the Android WebView, Firefox since 126) has it.
 *
 * Kept in this browser's localStorage beside the palette pick, for the same
 * reason: how big things are drawn is this screen's, and two browsers on
 * one profile are two screens.
 *
 * The default depends on the platform (the user, 2026-10-01: "125% only in
 * android! desktop = 100%"): the Android app opens at 125%, a phone held at
 * arm's length wanting the page larger than the px the views were made in;
 * the desktop app and a browser at 100%, the browser's own size. Only the
 * default leaves nothing in storage, so on Android 125 clears the key and
 * 100 is written, elsewhere the other way round. The Android app is told by
 * its bridge object (`androidShell()`), which the shell puts in the window
 * before the page loads (MainActivity's onWebViewCreate), so it is there
 * when main.ts applies the scale before the first paint.
 *
 * The smallest step was 75 until 0.9.0-beta5 (the user, 2026-11-22: "replace
 * 75% display size to 85%"); a 75 still in storage reads as 85 and is
 * written back so.
 */

import { androidShell } from './android-shell.js';

/** The steps, in per cent. */
export const SCALES = [85, 100, 125, 150] as const;
export type Scale = (typeof SCALES)[number];

/** The default on the Android app; everywhere else it is `DEFAULT_SCALE`. */
export const ANDROID_DEFAULT_SCALE: Scale = 125;
/** The default on the desktop app and in a browser. */
export const DEFAULT_SCALE: Scale = 100;

/** This platform's default: 125 in the Android app, 100 elsewhere. */
export function defaultScale(): Scale {
    return androidShell() ? ANDROID_DEFAULT_SCALE : DEFAULT_SCALE;
}

export const SCALE_KEY = 'anotherim.scale';

const listeners = new Set<() => void>();

let chosen: Scale | null = null;
let loaded = false;

/** The step a stored 75 (the smallest step before 0.9.0-beta5) now means. */
const RETIRED: Readonly<Record<number, Scale>> = { 75: 85 };

/** The scale a stored value means, or nothing for one that is not a step. */
export function scaleNamed(v: string | null): Scale | null {
    if (!v) return null;
    const n = Number(v);
    if (RETIRED[n]) return RETIRED[n];
    return (SCALES as readonly number[]).includes(n) ? (n as Scale) : null;
}

function load(): void {
    if (loaded) return;
    loaded = true;
    try {
        const raw = localStorage.getItem(SCALE_KEY);
        chosen = scaleNamed(raw);
        // A retired step (75) written back as the one it now means.
        if (chosen !== null && raw !== String(chosen)) localStorage.setItem(SCALE_KEY, String(chosen));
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
    return chosen ?? defaultScale();
}

/** Put the scale in force on <html>; 100% leaves no style behind, Android's default 125 is a zoom of 1.25. */
export function applyScale(): void {
    const s = currentScale();
    const root = document.documentElement.style as CSSStyleDeclaration & { zoom?: string };
    root.zoom = s === 100 ? '' : String(s / 100);
    for (const fn of [...listeners]) fn();
}

/** A step out of `SCALES`; this platform's default clears the key rather than writing it, any other step is written. */
export function chooseScale(s: Scale): void {
    load();
    if (!SCALES.includes(s)) return;
    const def = defaultScale();
    if (s === chosen || (chosen === null && s === def)) return;
    chosen = s === def ? null : s;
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
 * of a fixed box, in its CSS pixels (`k` of them per window pixel). With
 * `above`, the top of the button it opens under, it flips above the button
 * when it does not fit below and the room above is the larger.
 */
export function placeInside(
    at: { x: number; y: number; above?: number },
    size: { width: number; height: number },
    bounds: Box,
    k: number,
    margin = 8,
): { left: number; top: number } {
    const x = Math.max(bounds.left + margin, Math.min(at.x, bounds.right - size.width - margin));
    // A box opened under a button (`above`: the button's top) that does not
    // fit below it opens above it when there is more room there, its foot
    // at `above`, rather than pushed up over the button it came from.
    const short = at.y + size.height > bounds.bottom - margin;
    const flip = at.above !== undefined && short && at.above - bounds.top > bounds.bottom - at.y;
    const want = flip ? at.above! - size.height : at.y;
    const y = Math.max(bounds.top + margin, Math.min(want, bounds.bottom - size.height - margin));
    return { left: (x - bounds.left) * k, top: (y - bounds.top) * k };
}
