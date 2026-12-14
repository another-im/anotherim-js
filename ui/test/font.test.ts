import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The interface face is the system's on every platform (the user, 2026-10-02:
// "in android they are beautiful, so I wish fonts to be beautiful and
// "system" in all platforms"). One family list in theme.css serves all the
// engines, so what each draws is decided by the order of the names in it.
// Since 2026-12-14 the bundled Fira Sans leads it (the owner: the design's
// face, the header, the tabs and the list one family), the system's behind.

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

    it("is the bundled Fira Sans first (the owner, 2026-12-14), the system's own behind it", () => {
        expect(font[0]).toBe('Fira Sans');
        expect(at('Fira Sans')).toBeLessThan(at('system-ui'));
    });

    it('behind it, the GTK font in WebKitGTK: -webkit-system-font before system-ui', () => {
        // WebKitGTK maps system-ui to fontconfig's default sans, not to
        // gtk-font-name; -webkit-system-font is the desktop's face.
        expect(font[1]).toBe('-webkit-system-font');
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
        expect(beforeSystemUi).toEqual(['Fira Sans', '-webkit-system-font', 'Segoe UI Variable Text']);
        expect(at('system-ui')).toBeLessThan(at('Roboto'));
    });

    it('names the Linux faces, then the generic family, then the colour emoji fonts', () => {
        for (const name of ['Ubuntu', 'Cantarell', 'Noto Sans', 'DejaVu Sans']) {
            expect(at(name)).toBeGreaterThan(at('Roboto'));
            expect(at(name)).toBeLessThan(at('sans-serif'));
        }
        expect(font.slice(at('sans-serif') + 1)).toEqual(['Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji']);
    });

    it('Prefer system fonts swaps in the system chain as it was before Fira Sans, the narrow face too: one rule on <html>', () => {
        const rule = theme.match(/:root\[data-font='system'\]\s*{([^}]*)}/)?.[1] ?? '';
        const sys = rule.match(/--font:\s*([^;]+);/)?.[1].split(',').map((n) => n.trim().replace(/^"(.*)"$/, '$1')) ?? [];
        expect(sys).toEqual(font.slice(1));
        expect(rule).toMatch(/--font-narrow:\s*var\(--font\);/);
    });

    it('keeps the bundled condensed face for the narrow bar, then a system condensed cut, then the body face', () => {
        expect(families('--font-narrow')).toEqual(['Fira Sans Condensed', 'Roboto Condensed', 'Ubuntu Condensed', 'Arial Narrow', 'var(--font)']);
    });

    it("draws code, the XML console, fingerprints and logs in the bundled Fira Mono (the owner, 2026-12-15), the system's monospace chain behind it", () => {
        const mono = families('--font-mono');
        expect(mono).toEqual(['Fira Mono', 'ui-monospace', 'Cascadia Code', 'Source Code Pro', 'Menlo', 'monospace']);
    });

    it('Prefer system fonts gives the monospace text the system chain alone, as before Fira Mono', () => {
        const rule = theme.match(/:root\[data-font='system'\]\s*{([^}]*)}/)?.[1] ?? '';
        const sys = rule.match(/--font-mono:\s*([^;]+);/)?.[1].split(',').map((n) => n.trim().replace(/^"(.*)"$/, '$1')) ?? [];
        expect(sys).toEqual(families('--font-mono').slice(1));
    });

    it('bundles Fira Sans (400-700), Fira Sans Condensed (400-600) and Fira Mono (400, 500, 700), each in Latin, Latin Extended and Cyrillic subsets, then the workspace symbols; nothing preloads a font', () => {
        const css = readdirSync(join(src, 'styles')).map((f) => readFileSync(join(src, 'styles', f), 'utf8'));
        const faces = css.flatMap((t) => [...t.matchAll(/@font-face\s*{[^}]*}/g)].map((m) => m[0]));
        const fam = (f: string) => /font-family:\s*'([^']+)'/.exec(f)?.[1];
        const fira = (name: string) => faces.filter((f) => fam(f) === name).map((f) => /font-weight:\s*(\d+)/.exec(f)?.[1]);
        expect(fira('Fira Sans')).toEqual(['400', '400', '400', '500', '500', '500', '600', '600', '600', '700', '700', '700']);
        expect(fira('Fira Sans Condensed')).toEqual(['400', '400', '400', '500', '500', '500', '600', '600', '600']);
        expect(fira('Fira Mono')).toEqual(['400', '400', '400', '500', '500', '500', '700', '700', '700']);
        expect(faces.filter((f) => fam(f) === 'Workspace Symbols')).toHaveLength(3);
        // Every cut is a subset the engine fetches only for the text that needs it, and is shipped.
        for (const f of faces.filter((x) => fam(x)?.startsWith('Fira'))) {
            expect(f).toMatch(/unicode-range:/);
            const file = /url\('\/fonts\/([^']+)'\)/.exec(f)?.[1] ?? '';
            expect(readdirSync(join(src, '..', 'public', 'fonts'))).toContain(file);
        }
        // The symbols' faces each cover their own glyphs alone, never the text.
        const symbols = css.flatMap((t) => [...t.matchAll(/@font-face\s*{[^}]*'Workspace Symbols'[^}]*}/g)].map((m) => m[0]));
        expect(symbols.every((f) => /unicode-range:/.test(f))).toBe(true);
        const html = readFileSync(join(src, '..', 'index.html'), 'utf8');
        expect(html).not.toMatch(/rel="preload"[^>]*as="font"/);
    });
});
