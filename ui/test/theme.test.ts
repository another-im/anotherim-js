import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The palette is the one thing here with no runtime error when it is wrong: a
 * `var(--typo)` resolves to nothing and the element is drawn transparent, or
 * black on black, and no test that reads the DOM notices. So the tokens are
 * checked as text.
 *
 * Five light and five dark palettes (six of them from `Theme.qml`, the
 * defaults Signal Desktop's) have to agree on all twenty-six tokens,
 * because every view reads all twenty-six.
 */

const root = join(import.meta.dirname, '..', 'src');
const themeCss = readFileSync(join(root, 'styles', 'theme.css'), 'utf8');

/** Every `--token:` declared inside a `[data-theme=...]` block. */
function palettes(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    const re = /\[data-theme='([^']+)'\]\s*\{([^}]*)\}/g;
    for (const [, name, block] of themeCss.matchAll(re)) {
        const tokens = new Set([...(block ?? '').matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1] as string));
        out.set(name as string, tokens);
    }
    return out;
}

/**
 * Every `--token:` declared anywhere -- the stylesheets, and the components
 * themselves, which legitimately set a few of their own (`--size` on an
 * avatar, `--tint` on a nickname). A token declared nowhere is the typo this
 * test is for.
 */
function declared(): Set<string> {
    const all = new Set<string>();
    for (const dir of ['styles', 'views']) {
        for (const file of files(join(root, dir))) {
            const text = readFileSync(file, 'utf8');
            for (const m of text.matchAll(/(--[\w-]+)\s*:/g)) all.add(m[1] as string);
        }
    }
    return all;
}

/** Every file under a directory, sheets/ and the like included. */
function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
    );
}

/**
 * Every `var(--token)` a component asks for without a fallback. One with a
 * fallback (`var(--sheet-width, 480px)`) is a knob a caller may set, not a
 * token anyone has to declare.
 */
function used(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const file of files(join(root, 'views'))) {
        if (!file.endsWith('.ts')) continue;
        const text = readFileSync(file, 'utf8');
        for (const m of text.matchAll(/var\((--[\w-]+)\s*\)/g)) {
            const token = m[1] as string;
            out.set(token, [...(out.get(token) ?? []), file.slice(root.length + 1)]);
        }
    }
    return out;
}

describe('theme', () => {
    it('carries five light and five dark palettes', () => {
        expect([...palettes().keys()]).toEqual(['day', 'duck', 'ocean', 'sage', 'wechat', 'twilight', 'midnight', 'slate', 'forest', 'plum']);
    });

    it('gives every palette the same twenty-six tokens', () => {
        const all = palettes();
        const reference = [...(all.get('duck') as Set<string>)].sort();
        expect(reference).toHaveLength(26);
        expect(reference).toContain('--bubble-out-text');
        expect(reference).toContain('--bubble-out-dim');
        expect(reference).toContain('--receipt');
        expect(reference).toContain('--receipt-edge');
        expect(reference).toContain('--wallpaper-fill');
        expect(reference).toContain('--wallpaper-ink');
        for (const [name, tokens] of all) {
            expect([...tokens].sort(), `palette ${name}`).toEqual(reference);
        }
    });

    it('declares every token a component reads', () => {
        const have = declared();
        const missing = [...used()].filter(([token]) => !have.has(token));
        expect(missing.map(([t, files]) => `${t} (used in ${files.join(', ')})`)).toEqual([]);
    });

    it('starts on twilight, and following the system means day or twilight', async () => {
        // The user (2026-09-28 evening): the default is Night, renamed Twilight,
        // in every edition -- the morning's pick of midnight undone.
        expect(palettes().has('twilight')).toBe(true);
        expect(palettes().has('day')).toBe(true);
        const { DEFAULT_PALETTE, SYSTEM_DARK, SYSTEM_LIGHT, currentPalette, followsSystem } = await import('../src/state/theme.js');
        expect(DEFAULT_PALETTE).toBe('twilight');
        expect(SYSTEM_DARK).toBe('twilight');
        expect(SYSTEM_LIGHT).toBe('day');
        // No storage and no pick here (a node environment): the default.
        expect(followsSystem()).toBe(false);
        expect(currentPalette()).toBe('twilight');
    });

    it('cycles through exactly the palettes the stylesheet has, light first', async () => {
        const { PALETTES, DARK_PALETTES } = await import('../src/state/theme.js');
        expect([...PALETTES]).toEqual([...palettes().keys()]);
        expect(PALETTES.slice(5)).toEqual(DARK_PALETTES);
    });

    it('reads a stored pick of a palette that is gone as its nearest', async () => {
        const { paletteNamed } = await import('../src/state/theme.js');
        expect(paletteNamed('conversations')).toBe('day');
        expect(paletteNamed('mallard')).toBe('sage');
        expect(paletteNamed('rose')).toBe('duck');
        // Twilight under its old name.
        expect(paletteNamed('night')).toBe('twilight');
        expect(paletteNamed('plum')).toBe('plum');
        expect(paletteNamed('nope')).toBeNull();
        expect(paletteNamed(null)).toBeNull();
    });
});
