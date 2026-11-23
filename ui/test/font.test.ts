import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The interface face is the system's on every platform (the user, 2026-10-02:
// "in android they are beautiful, so I wish fonts to be beautiful and
// "system" in all platforms"). One family list in theme.css serves all the
// engines, so what each draws is decided by the order of the names in it.

const src = join(import.meta.dirname, '..', 'src');
const theme = readFileSync(join(src, 'styles', 'theme.css'), 'utf8');

/** The family names a custom property of theme.css's :root is given, in order. */
function families(prop: string): string[] {
    const value = theme.match(new RegExp(`\\n\\s*${prop}:\\s*([^;]+);`))?.[1] ?? '';
    return value
        .split(',')
        .map((n) => n.trim().replace(/^"(.*)"$/, '$1'))
        .filter(Boolean);
}

describe('the interface face', () => {
    const font = families('--font');
    const at = (name: string) => font.indexOf(name);

    it('is the GTK font in WebKitGTK: -webkit-system-font before system-ui', () => {
        // WebKitGTK maps system-ui to fontconfig's default sans, not to
        // gtk-font-name; -webkit-system-font is the desktop's face.
        expect(font[0]).toBe('-webkit-system-font');
        expect(at('-webkit-system-font')).toBeLessThan(at('system-ui'));
    });

    it("is Segoe UI Variable Text on Windows 11, before system-ui's Segoe UI", () => {
        expect(at('Segoe UI Variable Text')).toBeGreaterThan(-1);
        expect(at('Segoe UI Variable Text')).toBeLessThan(at('system-ui'));
        expect(at('system-ui')).toBeLessThan(at('Segoe UI'));
    });

    it('is SF on macOS and Roboto on Android, as system-ui already drew there', () => {
        expect(at('-apple-system')).toBeGreaterThan(-1);
        expect(at('BlinkMacSystemFont')).toBeGreaterThan(-1);
        // Android's WebView knows neither name before system-ui, so it draws
        // what it drew before this list: system-ui, then Roboto by name.
        const beforeSystemUi = font.slice(0, at('system-ui'));
        expect(beforeSystemUi).toEqual(['-webkit-system-font', 'Segoe UI Variable Text']);
        expect(at('system-ui')).toBeLessThan(at('Roboto'));
    });

    it('names the Linux faces, then the generic family, then the colour emoji fonts', () => {
        for (const name of ['Ubuntu', 'Cantarell', 'Noto Sans', 'DejaVu Sans']) {
            expect(at(name)).toBeGreaterThan(at('Roboto'));
            expect(at(name)).toBeLessThan(at('sans-serif'));
        }
        expect(font.slice(at('sans-serif') + 1)).toEqual(['Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji']);
    });

    it('keeps the bundled condensed face for the narrow bar, then a system condensed cut, then the body face', () => {
        expect(families('--font-narrow')).toEqual(['Fira Sans Condensed', 'Roboto Condensed', 'Ubuntu Condensed', 'Arial Narrow', 'var(--font)']);
    });

    it('bundles no body face: the @font-faces are the condensed one and the workspace symbols (unicode-range subsets), and nothing preloads a font', () => {
        const css = readdirSync(join(src, 'styles')).map((f) => readFileSync(join(src, 'styles', f), 'utf8'));
        const faces = css.flatMap((t) => [...t.matchAll(/@font-face\s*{[^}]*font-family:\s*'([^']+)'/g)].map((m) => m[1]));
        expect(faces).toEqual(['Fira Sans Condensed', 'Workspace Symbols', 'Workspace Symbols', 'Workspace Symbols']);
        // The symbols' faces each cover their own glyphs alone, never the text.
        const symbols = css.flatMap((t) => [...t.matchAll(/@font-face\s*{[^}]*'Workspace Symbols'[^}]*}/g)].map((m) => m[0]));
        expect(symbols.every((f) => /unicode-range:/.test(f))).toBe(true);
        const html = readFileSync(join(src, '..', 'index.html'), 'utf8');
        expect(html).not.toMatch(/rel="preload"[^>]*as="font"/);
    });
});
