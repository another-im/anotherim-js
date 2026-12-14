import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CUSTOM_CSS_MAX, sanitizeCss } from '../src/state/custom-css.js';
import { DEFAULT_THEME, THEME_EXTENSION, THEME_MARKER, readTheme, themeFile, themeFileName, themeHeader } from '../src/state/custom-theme.js';

/*
 * Custom CSS as theme files (the owner, 2026-12-14): plain CSS,
 * `<name>.another-theme.css`, the marker on the first line; the default
 * theme documents the tokens, every line a comment.
 */

const themeCss = readFileSync(new URL('../src/styles/theme.css', import.meta.url), 'utf8');

describe('theme files', () => {
    it('are named <name>.another-theme.css', () => {
        expect(THEME_EXTENSION).toBe('.another-theme.css');
        expect(themeFileName('My Blue')).toBe('my-blue.another-theme.css');
        expect(themeFileName('  ')).toBe('theme.another-theme.css');
        expect(themeFileName('../x')).toBe('..-x.another-theme.css');
    });

    it('carry the header line, and read back', () => {
        const text = themeFile('Mine', '0.10.0', ':root { --gutter: 20px; }');
        expect(text.split('\n')[0]).toBe(themeHeader('Mine', '0.10.0'));
        expect(text.startsWith(THEME_MARKER)).toBe(true);
        expect(readTheme(text)).toEqual({ name: 'Mine', css: text });
        // A text with a header already gets the new one, not two.
        expect(themeFile('Other', '1', text).match(/another\.im theme v1/g)).toHaveLength(1);
        // No comment can be closed early from the name.
        expect(themeHeader('a */ b', '1')).toBe(`${THEME_MARKER} name: a    b; app: 1 */`);
    });

    it('refuse a file without the marker on its first line', () => {
        expect(readTheme(':root { --gutter: 20px; }')).toBeNull();
        expect(readTheme(`\n${themeHeader('x', '1')}\n.a{}`)).toBeNull();
        expect(readTheme('/* another.im theme v2; name: x */\n.a{}')).toBeNull();
        expect(readTheme(`${THEME_MARKER} name: x\n.a{}`)).toBeNull();
    });

    it('refuse what is not plain text, or too big', () => {
        expect(readTheme(`${themeHeader('x', '1')}\n.a{}\u0000`)).toBeNull();
        expect(readTheme(`${themeHeader('x', '1')}\n${'a'.repeat(CUSTOM_CSS_MAX)}`)).toBeNull();
        expect(readTheme(`${themeHeader('x', '1')}\r\n.a { color: red; }\r\n`)).not.toBeNull();
    });
});

describe('the default theme', () => {
    it('is a theme file', () => {
        expect(readTheme(DEFAULT_THEME)?.name).toBe('Default');
    });

    it('changes nothing: every line a comment', () => {
        expect(DEFAULT_THEME.replace(/\/\*[\s\S]*?\*\//g, '').trim()).toBe('');
        expect(sanitizeCss(DEFAULT_THEME).removed).toEqual([]);
    });

    // Out of date: python3 tools/default-theme.py (its header says how).
    it('documents every token of theme.css with its value', () => {
        const decl = /^\s*(--[\w-]+):\s*([^;]+);/gm;
        const tokens = new Set([...themeCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(decl)].map((m) => m[1]));
        expect(tokens.size).toBeGreaterThan(100);
        for (const t of tokens) expect(DEFAULT_THEME, t).toContain(`${t}:`);
        for (const m of themeCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(decl)) {
            expect(DEFAULT_THEME, m[1]).toContain(`${m[1]}: ${m[2].replace(/\s+/g, ' ').trim()};`);
        }
    });

    it('is the one docs/ ships', () => {
        expect(readFileSync(new URL('../../docs/default.another-theme.css', import.meta.url), 'utf8')).toBe(DEFAULT_THEME);
    });
});
