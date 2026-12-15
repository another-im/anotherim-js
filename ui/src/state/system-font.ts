import { localGet, localSet } from './local.js';

/**
 * "Use system fonts" (Settings, Interface; the owner, 2026-12-14, on by
 * default since 2026-12-15): on, the system's own face everywhere, the list
 * header's name included; off, the bundled Fira Sans (theme.css `--font`).
 * Only an explicit off is stored ('0'); an older explicit on ('1') stays on. One attribute on
 * <html>, `data-font="system"`, which theme.css turns into the old system
 * chains for `--font`, `--font-narrow` and `--font-mono` (the bundled Fira
 * Mono otherwise). Kept in this browser, as the
 * theme, the scale and the visual effects are.
 */
export const SYSTEM_FONT_KEY = 'anotherim.system-font';

export function systemFontOn(): boolean {
    return localGet(SYSTEM_FONT_KEY) !== '0';
}

/** Put the choice in force on <html>. */
export function applySystemFont(): void {
    if (typeof document === 'undefined') return;
    if (systemFontOn()) document.documentElement.dataset.font = 'system';
    else delete document.documentElement.dataset.font;
}

export function setSystemFont(on: boolean): void {
    localSet(SYSTEM_FONT_KEY, on ? null : '0');
    applySystemFont();
}
