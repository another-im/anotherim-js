/**
 * The palette. Twilight (Signal Desktop's dark, `twilight`, the palette that
 * was `night`) until one is picked by hand in the Appearance card (the user,
 * 2026-09-28 evening: "default theme for all editions should be 'Night'
 * which should be renamed to 'Twilight'", which undid the morning's pick of
 * midnight); following the system's light or dark choice (`day` /
 * `twilight`) is a switch there, off by default. The ten are the five light ones and then the
 * five dark ones (`styles/theme.css`). No key cycles them any more
 * (2026-09-28).
 *
 * One difference from the Qt client, on purpose: it stores no pick and
 * starts on its default each time; a page keeps the pick in this browser's
 * localStorage, since a reload is not a restart and should not undo a
 * choice. It stays per browser rather than in tacky's `setting` table,
 * because two browsers on one profile are two screens.
 */

/** The five light palettes and then the five dark, which is the cycle order. */
export const PALETTES = ['day', 'duck', 'ocean', 'sage', 'wechat', 'twilight', 'midnight', 'slate', 'forest', 'plum'] as const;

export type Palette = (typeof PALETTES)[number];

/** The dark five, for anything that draws light and dark apart. */
export const DARK_PALETTES: readonly Palette[] = ['twilight', 'midnight', 'slate', 'forest', 'plum'];

/** The palette in force until one is picked or the system is followed. */
export const DEFAULT_PALETTE: Palette = 'twilight';

/** What following the system means: Signal's day, and the default dark. */
export const SYSTEM_LIGHT: Palette = 'day';
export const SYSTEM_DARK: Palette = 'twilight';

/** The stored value that means "follow the system" rather than a palette. */
const SYSTEM = 'system';

/**
 * The palettes that were, mapped to their nearest: a pick stored before
 * the list was cut to ten still lands somewhere like it, and `night` is
 * twilight under its old name.
 */
const GONE: Record<string, Palette> = { mallard: 'sage', rose: 'duck', conversations: 'day', night: 'twilight' };

/** The palette a stored name means: itself, the nearest to one that is gone, or nothing. */
export function paletteNamed(v: string | null): Palette | null {
    if (!v) return null;
    if ((PALETTES as readonly string[]).includes(v)) return v as Palette;
    return GONE[v] ?? null;
}

const KEY = 'anotherim.theme';

const listeners = new Set<() => void>();

type Pick = Palette | typeof SYSTEM;

function stored(): Pick | null {
    try {
        const v = localStorage.getItem(KEY);
        if (v === SYSTEM) return SYSTEM;
        return paletteNamed(v);
    } catch {
        // Storage blocked (a private window, a sandboxed frame): the default.
        return null;
    }
}

function store(v: Pick | null): void {
    try {
        if (v) localStorage.setItem(KEY, v);
        else localStorage.removeItem(KEY);
    } catch {
        // Not kept, but still applied for this page's life.
    }
}

let chosen: Pick | null = null;
let loaded = false;

function pick(): Pick | null {
    if (!loaded) {
        chosen = stored();
        loaded = true;
    }
    return chosen;
}

function systemDark(): boolean {
    return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

/** The palette the system's preference asks for. */
export function systemPalette(): Palette {
    return systemDark() ? SYSTEM_DARK : SYSTEM_LIGHT;
}

/** True while the switch to follow the system is on. */
export function followsSystem(): boolean {
    return pick() === SYSTEM;
}

/** The palette in force. */
export function currentPalette(): Palette {
    const p = pick();
    if (p === SYSTEM) return systemPalette();
    return p ?? DEFAULT_PALETTE;
}

/** Put the palette in force on <html>. */
export function applyTheme(): void {
    document.documentElement.dataset.theme = currentPalette();
    syncShellBars();
    for (const fn of [...listeners]) fn();
}

/**
 * The pick read again from storage and put in force: another window of this
 * page (the XML console's, `console-window.ts`) following a change made in
 * this one. `storage` events say which key changed; this is its key.
 */
export const THEME_KEY = KEY;
export function reloadTheme(): void {
    loaded = false;
    applyTheme();
}

/** Picking one by hand is what turns following the system off. */
export function choosePalette(p: Palette): void {
    chosen = p;
    loaded = true;
    store(p);
    applyTheme();
}

/** Follow the system's light or dark choice from now on. */
export function followSystem(): void {
    chosen = SYSTEM;
    loaded = true;
    store(SYSTEM);
    applyTheme();
}

/** Forget any pick: the default palette, the switch off. */
export function forgetPalette(): void {
    chosen = null;
    loaded = true;
    store(null);
    applyTheme();
}

/** The next palette after the one in force; kept for the tests, bound to no key. */
export function cyclePalette(): void {
    const at = PALETTES.indexOf(currentPalette());
    choosePalette(PALETTES[(at + 1) % PALETTES.length] as Palette);
}

export function onThemeChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** Follow the system's changes for as long as the switch is on. */
export function watchSystemTheme(): void {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme();
    // `addEventListener` on a MediaQueryList is newer than `addListener`;
    // WebKitGTK has both, older embeddings only the second.
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', on);
    else mq.addListener(on);
}

/**
 * The Android shell paints the status bar and the navigation bar itself
 * (MainActivity pads the page off them), in the colours the page names
 * here: the header's surface at the top, and at the bottom what the pane
 * ends in -- the composer's surface in a chat, the list's background
 * otherwise (`app-shell.ts` says which). Read from the computed style so a
 * palette change and a pane change both land; nothing but the Android
 * shell has `AndroidShell`, so everywhere else this is a no-op.
 */
type BarToken = '--surface' | '--background';
let bottomToken: BarToken = '--background';

export function shellBottom(token: BarToken): void {
    if (token === bottomToken) return;
    bottomToken = token;
    syncShellBars();
}

export function syncShellBars(): void {
    const shell = (globalThis as { AndroidShell?: { setSystemBars?: (top: string, bottom: string) => void } }).AndroidShell;
    if (typeof shell?.setSystemBars !== 'function' || typeof getComputedStyle !== 'function') return;
    const cs = getComputedStyle(document.documentElement);
    const top = cs.getPropertyValue('--surface').trim();
    const bottom = cs.getPropertyValue(bottomToken).trim();
    if (top && bottom) shell.setSystemBars(top, bottom);
}
