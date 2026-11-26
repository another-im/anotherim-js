/**
 * The theme: Night or Day (the user, 2026-10-12: "Let's keep two themes:
 * day and night"), or following the system's light or dark choice (Day by
 * day, Night by night). One choice in Settings, Appearance (the user,
 * 2026-10-27, replacing the two switches of 2026-10-12): System, the
 * default, Day or Night. Nothing stored follows the system; a theme stored
 * by hand -- Night or Day, or an old palette mapped to one -- is that
 * theme, so a pick made before keeps its theme.
 * They replace the ten palettes of 2026-09-28 (five light, five dark): Night
 * is the one that was `twilight`, Day the old `day` for the window and
 * `ocean` for the chat side (`styles/theme.css`). The accent colour drawn
 * over either is `state/accent.ts`'s.
 *
 * One difference from the Qt client, on purpose: it stores no pick and
 * starts on its default each time; a page keeps the pick in this browser's
 * localStorage -- the desktop and Android apps' webview has its own -- since
 * a reload is not a restart and should not undo a choice. It stays per
 * browser rather than in tacky's `setting` table, because two browsers on
 * one profile are two screens.
 */
import { androidShell } from './android-shell.js';

/** The two themes, the default first. */
export const THEMES = ['night', 'day'] as const;

export type Theme = (typeof THEMES)[number];

/** The theme where the system says nothing of light or dark (no `prefers-color-scheme`). */
export const DEFAULT_THEME: Theme = 'night';

/** What following the system means. */
export const SYSTEM_LIGHT: Theme = 'day';
export const SYSTEM_DARK: Theme = 'night';

/** The stored value that means "follow the system" rather than a theme. */
const SYSTEM = 'system';

/**
 * The palettes that were, each to the theme of its kind: a light one to
 * Day, a dark one to Night, so a pick stored before 2026-10-12 lands on
 * the nearer of the two rather than on nothing. `night` is a theme again,
 * as it was before it became `twilight`; the three cut on 2026-09-28
 * (mallard, rose, conversations) were light.
 */
const GONE: Record<string, Theme> = {
    duck: 'day',
    ocean: 'day',
    sage: 'day',
    wechat: 'day',
    mallard: 'day',
    rose: 'day',
    conversations: 'day',
    twilight: 'night',
    midnight: 'night',
    slate: 'night',
    forest: 'night',
    plum: 'night',
};

/** The theme a stored name means: itself, the one an old palette became, or nothing. */
export function themeNamed(v: string | null): Theme | null {
    if (!v) return null;
    if ((THEMES as readonly string[]).includes(v)) return v as Theme;
    return GONE[v] ?? null;
}

const KEY = 'anotherim.theme';

const listeners = new Set<() => void>();

type Pick = Theme | typeof SYSTEM;

function stored(): Pick | null {
    try {
        const v = localStorage.getItem(KEY);
        if (v === SYSTEM) return SYSTEM;
        return themeNamed(v);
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
    if (typeof matchMedia !== 'function') return DEFAULT_THEME === 'night';
    if (matchMedia('(prefers-color-scheme: dark)').matches) return true;
    if (matchMedia('(prefers-color-scheme: light)').matches) return false;
    return DEFAULT_THEME === 'night';
}

/** The theme the system's preference asks for. */
export function systemTheme(): Theme {
    return systemDark() ? SYSTEM_DARK : SYSTEM_LIGHT;
}

/** True while System is the choice: the default, with nothing picked. */
export function followsSystem(): boolean {
    const p = pick();
    return p === SYSTEM || p === null;
}

/**
 * A workspace's own light or dark (state/workspace-appearance.ts) while it
 * is in front: over the pick, never stored; null for the pick.
 */
let override: Theme | 'system' | null = null;

/** Put a workspace's theme in force, or with null the pick again. */
export function setThemeOverride(v: Theme | 'system' | null): void {
    if (v === override) return;
    override = v;
    applyTheme();
}

/** This device's own pick, whatever a workspace in front says (Settings shows it). */
export function pickedTheme(): Theme {
    const p = pick();
    return p === SYSTEM || p === null ? systemTheme() : p;
}

/** The theme in force. */
export function currentTheme(): Theme {
    if (override === 'system') return systemTheme();
    if (override) return override;
    const p = pick();
    if (p === SYSTEM || p === null) return systemTheme();
    return p;
}

/** Put the theme in force on <html>; the accent follows (`state/accent.ts` listens). */
export function applyTheme(): void {
    document.documentElement.dataset.theme = currentTheme();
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
export function chooseTheme(p: Theme): void {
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

/** Forget any pick: the system followed, as at first. */
export function forgetTheme(): void {
    chosen = null;
    loaded = true;
    store(null);
    applyTheme();
}

export function onThemeChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** Follow the system's changes for as long as System is the choice. */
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
 * theme change and a pane change both land; nothing but the Android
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
    const shell = androidShell();
    if (!shell || typeof getComputedStyle !== 'function') return;
    const cs = getComputedStyle(document.documentElement);
    const top = cs.getPropertyValue('--surface').trim();
    // The composer is on the chat side, which has colours of its own in Day
    // (`styles/theme.css`'s `--chat-*` twins).
    const bottom = cs.getPropertyValue(bottomToken === '--surface' ? '--chat-surface' : bottomToken).trim();
    if (top && bottom) shell.setSystemBars(top, bottom);
}
