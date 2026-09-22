/**
 * The palette, as `Theme.qml` picks it: the system's light or dark choice
 * (`conversations` / `midnight`) until one is picked by hand, and Ctrl+T
 * cycling through the nine in `Theme.qml`'s order.
 *
 * One difference, on purpose: the Qt client stores no pick and starts on the
 * system each time; a page keeps it in this browser's localStorage, since a
 * reload is not a restart and should not undo a choice. It stays per browser
 * rather than in tacky's `setting` table, because two browsers on one
 * profile are two screens.
 */

/** In `Theme.qml`'s `palettes` order, which is the cycle order. */
export const PALETTES = [
    'duck',
    'mallard',
    'ocean',
    'rose',
    'sage',
    'wechat',
    'conversations',
    'midnight',
    'plum',
] as const;

export type Palette = (typeof PALETTES)[number];

export const SYSTEM_LIGHT: Palette = 'conversations';
export const SYSTEM_DARK: Palette = 'midnight';

const KEY = 'anotherim.theme';

const listeners = new Set<() => void>();

function stored(): Palette | null {
    try {
        const v = localStorage.getItem(KEY);
        return v && (PALETTES as readonly string[]).includes(v) ? (v as Palette) : null;
    } catch {
        // Storage blocked (a private window, a sandboxed frame): follow the system.
        return null;
    }
}

function store(v: Palette | null): void {
    try {
        if (v) localStorage.setItem(KEY, v);
        else localStorage.removeItem(KEY);
    } catch {
        // Not kept, but still applied for this page's life.
    }
}

let chosen: Palette | null = null;
let loaded = false;

function pick(): Palette | null {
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

/** True until a palette is picked by hand. */
export function followsSystem(): boolean {
    return pick() === null;
}

/** The palette in force. */
export function currentPalette(): Palette {
    return pick() ?? systemPalette();
}

/** Put the palette in force on <html>. */
export function applyTheme(): void {
    document.documentElement.dataset.theme = currentPalette();
    for (const fn of [...listeners]) fn();
}

/** Picking one by hand is what stops following the system. */
export function choosePalette(p: Palette): void {
    chosen = p;
    loaded = true;
    store(p);
    applyTheme();
}

export function followSystem(): void {
    chosen = null;
    loaded = true;
    store(null);
    applyTheme();
}

/** The next palette after the one in force (Ctrl+T). */
export function cyclePalette(): void {
    const at = PALETTES.indexOf(currentPalette());
    choosePalette(PALETTES[(at + 1) % PALETTES.length] as Palette);
}

export function onThemeChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** Follow the system's changes for as long as nothing was picked. */
export function watchSystemTheme(): void {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme();
    // `addEventListener` on a MediaQueryList is newer than `addListener`;
    // WebKitGTK has both, older embeddings only the second.
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', on);
    else mq.addListener(on);
}
