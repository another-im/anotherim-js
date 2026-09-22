import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The palette is the one thing here with no runtime error when it is wrong: a
 * `var(--typo)` resolves to nothing and the element is drawn transparent, or
 * black on black, and no test that reads the DOM notices. So the tokens are
 * checked as text.
 *
 * The names come from `another-im-qt/Theme.qml`, kebab-cased. Nine palettes have
 * to agree on all twenty, because every view reads all twenty.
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
 * avatar, `--hue` on a nickname). A token declared nowhere is the typo this
 * test is for.
 */
function declared(): Set<string> {
    const all = new Set<string>();
    for (const dir of ['styles', 'views']) {
        for (const file of readdirSync(join(root, dir))) {
            const text = readFileSync(join(root, dir, file), 'utf8');
            for (const m of text.matchAll(/(--[\w-]+)\s*:/g)) all.add(m[1] as string);
        }
    }
    return all;
}

/** Every `var(--token)` a component asks for. */
function used(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const views = join(root, 'views');
    for (const file of readdirSync(views)) {
        if (!file.endsWith('.ts')) continue;
        const text = readFileSync(join(views, file), 'utf8');
        for (const m of text.matchAll(/var\((--[\w-]+)/g)) {
            const token = m[1] as string;
            out.set(token, [...(out.get(token) ?? []), file]);
        }
    }
    return out;
}

describe('theme', () => {
    it('carries the nine palettes Theme.qml defines', () => {
        expect([...palettes().keys()].sort()).toEqual(
            ['conversations', 'duck', 'mallard', 'midnight', 'ocean', 'plum', 'rose', 'sage', 'wechat'].sort(),
        );
    });

    it('gives every palette the same twenty tokens', () => {
        const all = palettes();
        const reference = [...(all.get('duck') as Set<string>)].sort();
        expect(reference).toHaveLength(20);
        for (const [name, tokens] of all) {
            expect([...tokens].sort(), `palette ${name}`).toEqual(reference);
        }
    });

    it('declares every token a component reads', () => {
        const have = declared();
        const missing = [...used()].filter(([token]) => !have.has(token));
        expect(missing.map(([t, files]) => `${t} (used in ${files.join(', ')})`)).toEqual([]);
    });

    it('has a light default and a dark one, as Theme.qml picks them', () => {
        // `main.ts` chooses between exactly these two from prefers-color-scheme.
        expect(palettes().has('conversations')).toBe(true);
        expect(palettes().has('midnight')).toBe(true);
        const main = readFileSync(join(root, 'main.ts'), 'utf8');
        expect(main).toContain("'midnight'");
        expect(main).toContain("'conversations'");
    });
});
