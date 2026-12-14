/**
 * The interface scale: the whole page drawn at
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
 * The default depends on the platform: the Android app opens at 125%, a phone held at
 * arm's length wanting the page larger than the px the views were made in;
 * the desktop app and a browser at 100%, the browser's own size. Only the
 * default leaves nothing in storage, so on Android 125 clears the key and
 * 100 is written, elsewhere the other way round. The Android app is told by
 * its bridge object (`androidShell()`), which the shell puts in the window
 * before the page loads (MainActivity's onWebViewCreate), so it is there
 * when main.ts applies the scale before the first paint.
 *
 * The smallest step used to be 75; a 75 left in storage from then is
 * rewritten as 85 once, by the migration SCALE_MIGRATION_KEY records, not
 * by the value, so a 75 written since (the raw editor's) stays 75.
 *
 * Settings' raw editor (state/raw-settings.ts) may write any whole per cent
 * from SCALE_MIN to SCALE_MAX (82, say) besides the steps, and every place
 * the scale is applied takes it as it is: a zoom of 0.82.
 */

import { androidShell } from './android-shell.js';
import { signal } from './observable.js';
import { localGet, localSet } from './local.js';

/** The steps, in per cent. */
export const SCALES = [85, 100, 125, 150] as const;
/** A whole per cent from SCALE_MIN to SCALE_MAX; the steps are what Appearance offers. */
export type Scale = number;
/** The hard bounds of any scale, in per cent. */
export const SCALE_MIN = 50;
export const SCALE_MAX = 200;

/** The default on the Android app; everywhere else it is `DEFAULT_SCALE`. */
export const ANDROID_DEFAULT_SCALE: Scale = 125;
/** The default on the desktop app and in a browser. */
export const DEFAULT_SCALE: Scale = 100;

/** This platform's default: 125 in the Android app, 100 elsewhere. */
export function defaultScale(): Scale {
    return androidShell() ? ANDROID_DEFAULT_SCALE : DEFAULT_SCALE;
}

export const SCALE_KEY = 'anotherim.scale';

const changes = signal();

let chosen: Scale | null = null;
let loaded = false;

/** The storage migrations done, a count: 1 rewrote the retired 75 as 85. */
export const SCALE_MIGRATION_KEY = 'anotherim.scale.migrated';
const SCALE_MIGRATION = 1;

/** The scale a stored value means, or nothing for one that is no whole per cent within the bounds. */
export function scaleNamed(v: string | null): Scale | null {
    if (!v || !/^\d+$/.test(v)) return null;
    const n = Number(v);
    return n >= SCALE_MIN && n <= SCALE_MAX ? n : null;
}

/** Once per browser: a 75 from when it was the smallest step becomes 85, the step that replaced it. */
function migrate(): void {
    if (Number(localGet(SCALE_MIGRATION_KEY) ?? '0') >= SCALE_MIGRATION) return;
    if (localGet(SCALE_KEY) === '75') localSet(SCALE_KEY, '85');
    localSet(SCALE_MIGRATION_KEY, String(SCALE_MIGRATION));
}

function load(): void {
    if (loaded) return;
    loaded = true;
    migrate();
    chosen = scaleNamed(localGet(SCALE_KEY));
}

function store(v: Scale | null): void {
    localSet(SCALE_KEY, v === null ? null : String(v));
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
    changes.emit();
}

/** A scale `scaleNamed` takes; this platform's default clears the key rather than writing it, any other is written. */
export function chooseScale(s: Scale): void {
    load();
    if (scaleNamed(String(s)) !== s) return;
    const def = defaultScale();
    if (s === chosen || (chosen === null && s === def)) return;
    chosen = s === def ? null : s;
    store(chosen);
    applyScale();
}

export const onScaleChange = changes.on;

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
