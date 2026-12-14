import { CUSTOM_CSS_MAX } from './custom-css.js';
import defaultTheme from '../styles/default-theme.css?raw';

/**
 * Custom CSS kept as theme files (the owner, 2026-12-14): plain CSS,
 * `<name>.another-theme.css`, its first line `THEME_MARKER` with the
 * version. What a file brings goes through custom-css.ts's sanitizer as
 * everything typed does (no `@import`, no remote `url()`, `data:` only).
 * Local files only: nothing is fetched or synced.
 *
 * The default theme (styles/default-theme.css, docs/default-theme.another-theme.css)
 * documents every token and primitive with its value, every line a
 * comment: applying it changes nothing.
 */
export const THEME_EXTENSION = '.another-theme.css';
export const THEME_MARKER = '/* another.im theme v1;';

/** The default theme's text. */
export const DEFAULT_THEME: string = defaultTheme;

/** A theme file's first line. */
export function themeHeader(name: string, app: string): string {
    const clean = (s: string) => s.replace(/[;*/\n\r]/g, ' ').trim();
    return `${THEME_MARKER} name: ${clean(name)}; app: ${clean(app)} */`;
}

/** A theme file's text: the header line, then the CSS (its own header line, if it has one, replaced). */
export function themeFile(name: string, app: string, css: string): string {
    const body = css.startsWith(THEME_MARKER) ? css.slice(css.indexOf('\n') + 1) : css;
    return `${themeHeader(name, app)}\n${body}`;
}

/** A file's name for a theme called `name`. */
export function themeFileName(name: string): string {
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'theme';
    return `${slug}${THEME_EXTENSION}`;
}

/**
 * A file read as a theme: its name and its CSS, the header line kept, or
 * null when it is not one -- no marker on its first line, over the size,
 * or not plain text.
 */
export function readTheme(text: string): { name: string; css: string } | null {
    if (text.length > CUSTOM_CSS_MAX) return null;
    // Plain text: no NUL, no other control character but tab and the line ends.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return null;
    const nl = text.indexOf('\n');
    const first = (nl < 0 ? text : text.slice(0, nl)).replace(/\r$/, '');
    if (!first.startsWith(THEME_MARKER) || !first.trimEnd().endsWith('*/')) return null;
    const name = /name:\s*([^;*]*)/.exec(first)?.[1]?.trim() ?? '';
    return { name, css: text };
}
