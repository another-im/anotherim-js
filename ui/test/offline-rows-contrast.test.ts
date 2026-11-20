import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast } from '../src/state/accent.js';
import { THEMES, type Theme } from '../src/state/theme.js';

/*
 * The room's Offline rows and blocked occupants (RV18 M5): dimmed, as Fluux
 * has them, but by the dim text colour rather than by fading the whole row,
 * which took the name, the address and the hat pills under 4.5:1. The face
 * alone fades.
 */

const src = join(import.meta.dirname, '..', 'src');
const css = readFileSync(join(src, 'styles/theme.css'), 'utf8');
const details = readFileSync(join(src, 'views/muc-details.ts'), 'utf8');
const composer = readFileSync(join(src, 'views/composer.ts'), 'utf8');

function tokens(theme: Theme): Record<string, string> {
    const all: Record<string, string> = {};
    for (const m of css.matchAll(new RegExp(`\\[data-theme='${theme}'\\]\\s*\\{([^}]*)\\}`, 'g'))) {
        for (const d of m[1]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) all[d[1]!] = d[2]!.trim();
    }
    return all;
}

/** Every rule body whose selector list names `sel`. */
function rulesOf(sel: string): string[] {
    const out: string[] = [];
    for (const m of details.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (m[1]!.split(',').some((s) => s.trim().startsWith(sel))) out.push(`${m[1]!.trim()} {${m[2]}}`);
    }
    return out;
}

describe("a room's Offline rows (RV18 M5)", () => {
    it('fade only the face; the words take the dim colour', () => {
        for (const sel of ['.occupant.absent', '.occupant.ignored']) {
            const rules = rulesOf(sel);
            expect(rules.length, sel).toBeGreaterThan(0);
            for (const r of rules) if (/opacity/.test(r)) expect(r, sel).toMatch(/^[^{]*\.pic\b[^{]*\{/);
            expect(rules.some((r) => r.includes(`${sel} .nickline strong`) && r.includes('color: var(--text-dim)'))).toBe(true);
            expect(rules.some((r) => r.includes(`${sel} .two`) && r.includes('color: var(--text-dim)'))).toBe(true);
        }
    });

    it("and the @ picker's absent: the face fades, the nick is dim", () => {
        const nick = composer.slice(composer.indexOf('.picker li.away .nick {'));
        expect(nick.slice(0, nick.indexOf('}'))).toContain('color: var(--text-dim)');
        expect(nick.slice(0, nick.indexOf('}'))).not.toContain('opacity');
    });

    for (const theme of THEMES) {
        it(`keep 4.5:1 on the pane, hovered too, in ${theme}`, () => {
            const t = tokens(theme);
            for (const ground of ['--background', '--surface', '--menu-hover']) {
                expect(contrast(t['--text-dim']!, t[ground]!), `${theme} ${ground}`).toBeGreaterThanOrEqual(4.5);
            }
        });
    }
});
