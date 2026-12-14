/**
 * Visual effects (design dialogs-1214 v3, kit.css's `--fx`): the interface's
 * gradients, highlights, shadows and animations, on by default; off,
 * everything is flat and still (shared-styles.ts, by the system's reduced
 * motion too). One variable on <html>: `data-depth="off"` sets `--fx` to 0
 * (styles/theme.css), and every rule that draws depth multiplies by it.
 * Kept in this browser, as the theme and the scale are.
 */
export const DEPTH_KEY = 'anotherim.depth';

export function depthOn(): boolean {
    try {
        return localStorage.getItem(DEPTH_KEY) !== '0';
    } catch {
        return true;
    }
}

/** Put the choice in force on <html>. */
export function applyDepth(): void {
    if (depthOn()) delete document.documentElement.dataset.depth;
    else document.documentElement.dataset.depth = 'off';
}

export function setDepth(on: boolean): void {
    try {
        if (on) localStorage.removeItem(DEPTH_KEY);
        else localStorage.setItem(DEPTH_KEY, '0');
    } catch {
        // No storage: in force for this page alone.
    }
    applyDepth();
}
