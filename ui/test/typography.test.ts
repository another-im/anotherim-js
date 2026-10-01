import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The type tokens (styles/theme.css), read as text the way theme.test.ts
 * reads the palettes: a token that drifted would break no test that renders
 * a component under jsdom, which draws nothing.
 *
 * The user (2026-10-01): "increase default font size by 1 point (that it
 * will be likely 110% from now)". The body was 14px, 10.5pt; one point more
 * is 11.5pt, 15.33px, 110% of what it was (109.5, to be exact). Every token
 * took the same step, so their order and their distances hold.
 */

const root = join(import.meta.dirname, '..', 'src');
const themeCss = readFileSync(join(root, 'styles', 'theme.css'), 'utf8');

const PX_PER_PT = 4 / 3;

/** A `--font-size*` token's declared value, as text, out of the `:root` block it is in. */
function token(name: string): string {
    const m = themeCss.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
    if (!m) throw new Error(`${name} is not declared in theme.css`);
    return (m[1] as string).trim();
}

/** A CSS length in pt or px, in px. */
function px(value: string): number {
    const m = /^([\d.]+)(pt|px)$/.exec(value);
    if (!m) throw new Error(`${value} is not a pt or px length`);
    const n = Number(m[1]);
    return m[2] === 'pt' ? n * PX_PER_PT : n;
}

/** Every file under a directory. */
function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
    );
}

describe('typography', () => {
    it('sets the body at 11.5pt, 15.33px, one point more than the 14px it was', () => {
        expect(token('--font-size')).toBe('11.5pt');
        expect(px(token('--font-size'))).toBeCloseTo(15.333, 2);
        expect(px(token('--font-size')) / 14).toBeCloseTo(1.095, 2);
    });

    it('moves the small, tiny and large tokens up the same point', () => {
        // 12px, 11px and 16px were 9, 8.25 and 12pt.
        expect(token('--font-size-small')).toBe('10pt');
        expect(token('--font-size-tiny')).toBe('9.25pt');
        expect(token('--font-size-large')).toBe('13pt');
        for (const [name, before] of [
            ['--font-size', 14],
            ['--font-size-small', 12],
            ['--font-size-tiny', 11],
            ['--font-size-large', 16],
        ] as const) {
            expect(px(token(name)) - before, name).toBeCloseTo(PX_PER_PT, 5);
        }
    });

    it('keeps the tokens in order, the small one under the body and the large one over it', () => {
        const body = px(token('--font-size'));
        const small = px(token('--font-size-small'));
        const tiny = px(token('--font-size-tiny'));
        const large = px(token('--font-size-large'));
        expect(tiny).toBeLessThan(small);
        expect(small).toBeLessThan(body);
        expect(body).toBeLessThan(large);
        // The steps a reader tells apart: at least a pixel between neighbours.
        expect(small - tiny).toBeGreaterThanOrEqual(1);
        expect(body - small).toBeGreaterThanOrEqual(1);
        expect(large - body).toBeGreaterThanOrEqual(1);
        // And the line, unitless, so it follows every token.
        expect(token('--line-height')).toBe('1.45');
    });

    it('is what the page reads: app.css puts --font-size on the body, and no view sets the body size by hand', () => {
        const appCss = readFileSync(join(root, 'styles', 'app.css'), 'utf8');
        expect(appCss).toMatch(/font-size:\s*var\(--font-size\)/);
        // A view may size a heading, a digit or a notice in px, but nothing
        // reads at the old body size of 14px, or at the 15px that sat a
        // touch over it, by that number: those moved with the body, to 14px
        // under it and 16px over it. The body's own size is the token's.
        const hardcoded: string[] = [];
        for (const file of files(join(root, 'views'))) {
            if (!file.endsWith('.ts')) continue;
            const text = readFileSync(file, 'utf8');
            for (const m of text.matchAll(/font-size:\s*(15|15\.33\d*|11|12|13)px/g)) {
                hardcoded.push(`${file.slice(root.length + 1)}: ${m[0]}`);
            }
        }
        expect(hardcoded).toEqual([]);
    });
});
