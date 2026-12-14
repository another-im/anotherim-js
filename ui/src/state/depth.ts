import { ReactiveElement, supportsAdoptingStyleSheets, type CSSResultOrNative } from 'lit';

/**
 * Visual effects (design dialogs-1214 v3, kit.css's `--fx`): the interface's
 * gradients, highlights, shadows and animations, on by default; off,
 * everything is flat and still (shared-styles.ts, by the system's reduced
 * motion too). One variable on <html>: `data-depth="off"` sets `--fx` to 0
 * (styles/theme.css), and every rule that draws depth multiplies by it.
 * Kept in this browser, as the theme and the scale are.
 *
 * Off also stops every transition and animation but a spinner's: one
 * constructed sheet (STILL), adopted by the document and every component,
 * holds the rule while the effects are off, and only under the system's
 * reduced motion while they are on -- reduced motion stills the movement
 * and leaves the shadows and the blur. A sheet rather than a style query
 * on --fx, which Firefox does not take.
 */
export const DEPTH_KEY = 'anotherim.depth';

export function depthOn(): boolean {
    try {
        return localStorage.getItem(DEPTH_KEY) !== '0';
    } catch {
        return true;
    }
}

const STILL_RULES = `*:not(.spinner, .spin, progress), *::before, *::after {
    transition: none !important;
    animation: none !important;
    scroll-behavior: auto !important;
}`;

const STILL: CSSStyleSheet | null = (() => {
    try {
        return supportsAdoptingStyleSheets ? new CSSStyleSheet() : null;
    } catch {
        return null;
    }
})();

/** The rule that stills the movement, as the choice and the system ask. */
export function stillRules(on: boolean): string {
    return on ? `@media (prefers-reduced-motion: reduce) { ${STILL_RULES} }` : STILL_RULES;
}

// Every Lit class finalised from now on gets the sheet (custom-css.ts does the same for the user's).
if (STILL) {
    const base = ReactiveElement as unknown as { finalizeStyles(styles?: unknown): CSSResultOrNative[] };
    const own = base.finalizeStyles;
    base.finalizeStyles = function (this: unknown, styles?: unknown): CSSResultOrNative[] {
        const list = own.call(this, styles);
        return list.includes(STILL) ? list : [STILL, ...list];
    };
}

/** Put the choice in force on <html> and in the stilling sheet. */
export function applyDepth(): void {
    const on = depthOn();
    if (on) delete document.documentElement.dataset.depth;
    else document.documentElement.dataset.depth = 'off';
    if (!STILL) return;
    try {
        STILL.replaceSync(stillRules(on));
    } catch {
        // An engine that will not take it: the movement stays.
    }
    if ('adoptedStyleSheets' in document && !document.adoptedStyleSheets.includes(STILL)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, STILL];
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
