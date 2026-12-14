import { localGet, localSet } from './local.js';

/**
 * "Prefer system fonts" (Settings, Interface; the owner, 2026-12-14): off
 * by default, the bundled Fira Sans (theme.css `--font`); on, the system's
 * own face everywhere, the list header's name included. One attribute on
 * <html>, `data-font="system"`, which theme.css turns into the old system
 * chains for `--font`, `--font-narrow` and `--font-mono` (the bundled Fira
 * Mono otherwise). Kept in this browser, as the
 * theme, the scale and the visual effects are.
 */
export const SYSTEM_FONT_KEY = 'anotherim.system-font';

export function systemFontOn(): boolean {
    return localGet(SYSTEM_FONT_KEY) === '1';
}

/** Put the choice in force on <html>. */
export function applySystemFont(): void {
    if (typeof document === 'undefined') return;
    if (systemFontOn()) document.documentElement.dataset.font = 'system';
    else delete document.documentElement.dataset.font;
}

export function setSystemFont(on: boolean): void {
    localSet(SYSTEM_FONT_KEY, on ? '1' : null);
    applySystemFont();
}
