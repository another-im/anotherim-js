/**
 * The theme: Night or Day, or following the system's light or dark choice
 * (Day by day, Night by night). One choice in Settings, Appearance: System, the
 * default, Day or Night. Nothing stored follows the system; a theme stored
 * by hand -- Night or Day, or an old palette mapped to one -- is that
 * theme, so a pick made before keeps its theme.
 * They replace the ten older palettes (five light, five dark): Night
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
import { signal } from './observable.js';
import { localGet, localJson, localSet, localSetJson } from './local.js';
import { pageWindow } from './windows.js';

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
 * Day, a dark one to Night, so an old stored pick lands on
 * the nearer of the two rather than on nothing. `night` is a theme again,
 * as it was before it became `twilight`; the three cut earlier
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

const changes = signal();

type Pick = Theme | typeof SYSTEM;

function stored(): Pick | null {
    const v = localGet(KEY);
    return v === SYSTEM ? SYSTEM : themeNamed(v);
}

function store(v: Pick | null): void {
    localSet(KEY, v || null);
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

/**
 * This window's Night mode, the drawer's switch (views/drawer.ts),
 * Telegram's: a quick override over everything else -- the Settings pick
 * and a workspace's own -- for this window alone. Kept in this device's
 * storage (`anotherim.theme.windows`, window id → theme), never a synced
 * setting, so each of the desktop app's windows (the main one, an undocked
 * record's, a New window's) remembers its own and no other device sees it.
 * A switch put back where the window would be without it clears the
 * override, and a pick in Settings clears this window's override too, so
 * the window follows Settings again.
 */
const WINDOWS_KEY = 'anotherim.theme.windows';

let windowId: string | null = null;

/** This window's id for its override: `main`, `view:<record>` for an undocked window, `window:<n>` for a New window. */
export function themeWindowId(): string {
    if (windowId === null) {
        const w = pageWindow(new URLSearchParams(typeof location === 'undefined' ? '' : location.search));
        windowId = w.number === 0 ? 'main' : w.view ? `view:${w.view}` : `window:${w.number}`;
    }
    return windowId;
}

/** Tests: be window `id` from now on (its override read again). */
export function useThemeWindow(id: string): void {
    windowId = id;
    ownTheme = undefined;
}

/** This window's override as last read or written; undefined until read. */
let ownTheme: Theme | null | undefined;

function windowOverrides(): Record<string, Theme> {
    const v = localJson(WINDOWS_KEY);
    const out: Record<string, Theme> = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [k, t] of Object.entries(v as Record<string, unknown>)) {
            const named = themeNamed(typeof t === 'string' ? t : null);
            if (named) out[k] = named;
        }
    }
    return out;
}

/** This window's own theme, the drawer's switch; null while it follows Settings (or the workspace in front). */
export function windowTheme(): Theme | null {
    if (ownTheme === undefined) ownTheme = windowOverrides()[themeWindowId()] ?? null;
    return ownTheme;
}

function keepWindowTheme(v: Theme | null): void {
    const all = windowOverrides();
    const id = themeWindowId();
    if (v) all[id] = v;
    else delete all[id];
    localSetJson(WINDOWS_KEY, all);
    ownTheme = v;
}

/** The theme this window would have without its own: the workspace in front's, else the pick. */
function baseTheme(): Theme {
    if (override === 'system') return systemTheme();
    if (override) return override;
    const p = pick();
    if (p === SYSTEM || p === null) return systemTheme();
    return p;
}

/** The drawer's switch: Night for this window, or Day; the one it would have anyway clears the override. */
export function setNightMode(on: boolean): void {
    const want: Theme = on ? 'night' : 'day';
    keepWindowTheme(want === baseTheme() ? null : want);
    applyTheme();
}

/** The theme in force. */
export function currentTheme(): Theme {
    const own = windowTheme();
    if (own) return own;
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
    changes.emit();
}

/**
 * The pick read again from storage and put in force: another window of this
 * page (the XML console's, `console-window.ts`) following a change made in
 * this one. `storage` events say which key changed; this is its key.
 */
export const THEME_KEY = KEY;
export function reloadTheme(): void {
    loaded = false;
    ownTheme = undefined;
    applyTheme();
}

/** Picking one by hand is what turns following the system off. */
export function chooseTheme(p: Theme): void {
    keepWindowTheme(null);
    chosen = p;
    loaded = true;
    store(p);
    applyTheme();
}

/** Follow the system's light or dark choice from now on. */
export function followSystem(): void {
    keepWindowTheme(null);
    chosen = SYSTEM;
    loaded = true;
    store(SYSTEM);
    applyTheme();
}

/** Forget any pick: the system followed, as at first. */
export function forgetTheme(): void {
    keepWindowTheme(null);
    chosen = null;
    loaded = true;
    store(null);
    applyTheme();
}

export const onThemeChange = changes.on;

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
