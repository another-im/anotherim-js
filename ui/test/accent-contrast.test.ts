import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCENT_PRESETS, accentTokens, contrast, mix, toHsl } from '../src/state/accent.js';
import { THEMES, type Theme } from '../src/state/theme.js';

/*
 * Every preset accent (and a few Auto might take from a picture) on the
 * surfaces it is drawn on, in both themes, held to WCAG AA (the user,
 * 2026-10-12: pastel accents, readable and clean in Day and Night): words
 * on the accent and on our own bubble 4.5:1, the accent as large text or a
 * control against what it sits on 3:1 -- the page title and links on the
 * window, the picked category in the preferences' column (the accent on a
 * 14% wash of itself), the picked segment (18%), the read ticks on our own
 * bubble. The tokens are the theme's from theme.css with the accent's
 * written over them, as <html> has them.
 */

const css = readFileSync(new URL('../src/styles/theme.css', import.meta.url), 'utf8');

/** A theme's tokens, both of Day's blocks merged, the twins defaulting to their tokens. */
function base(theme: Theme): Record<string, string> {
    const out: Record<string, string> = {};
    for (const m of css.matchAll(new RegExp(`\\[data-theme='${theme}'\\]\\s*\\{([^}]*)\\}`, 'g'))) {
        for (const d of m[1]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[d[1]!] = d[2]!.trim();
    }
    for (const k of Object.keys(out)) if (!k.startsWith('--chat-') && !(`--chat-${k.slice(2)}` in out)) out[`--chat-${k.slice(2)}`] = out[k]!;
    return out;
}

const AUTO_SAMPLES = ['#ffff00', '#7fffd4', '#ff69b4', '#000080', '#808000'];

const AA_TEXT = 4.5;
const AA_UI = 3;

for (const theme of THEMES) {
    describe(`every accent in ${theme}`, () => {
        const picks: Array<readonly [string, string | null]> = [
            ["the theme's own", null],
            ...Object.entries(ACCENT_PRESETS),
            ...AUTO_SAMPLES.map((h) => [`auto ${h}`, h] as const),
        ];
        for (const [name, hex] of picks) {
            it(`${name} (${hex ?? 'theme.css'}) reads on every surface it is drawn on`, () => {
                const t = { ...base(theme), ...(hex ? accentTokens(theme, hex) : {}) };
                const pairs: Array<[string, string, string, number]> = [];
                for (const side of ['', 'chat-']) {
                    const v = (k: string) => t[`--${side}${k}`]!;
                    const where = side ? 'chat side' : 'window';
                    pairs.push(
                        [`${where}: words on a button`, v('text-on-accent'), v('accent-fill'), AA_TEXT],
                        [`${where}: words on our own bubble`, v('bubble-out-text'), v('bubble-out'), AA_TEXT],
                        [`${where}: the read ticks on our own bubble`, v('receipt'), v('bubble-out'), AA_UI],
                        [`${where}: the accent on the background`, v('accent'), v('background'), AA_UI],
                        [`${where}: the accent on a surface`, v('accent'), v('surface'), AA_UI],
                    );
                    // The meta line (time, ticks) on our own bubble, where bubbles are
                    // drawn: Night's both sides, Day's chat side (0.7.9 T1).
                    if (theme === 'night' || side) pairs.push([`${where}: the meta line on our own bubble`, v('bubble-out-dim'), v('bubble-out'), AA_UI]);
                    // A link or a card's action in an incoming bubble (0.7.9), where bubbles are drawn.
                    if (theme === 'night' || side) pairs.push([`${where}: a link on the incoming bubble`, v('accent'), v('bubble-in'), AA_TEXT]);
                }
                // The preferences dialog's marks sit on the window's surface.
                pairs.push(
                    ['the picked category', t['--accent']!, mix(t['--accent']!, t['--surface']!, 0.14), AA_UI],
                    ['the picked segment', t['--accent']!, mix(t['--accent']!, t['--surface']!, 0.18), AA_UI],
                );
                const failing = pairs
                    .map(([what, fg, bg, need]) => ({ what, fg, bg, need, got: Math.round(contrast(fg, bg) * 100) / 100 }))
                    .filter((p) => p.got < p.need);
                expect(failing).toEqual([]);
            });
        }
    });
}

/*
 * The colours that stood between 3:1 and 4.5:1 until 0.7.9 (U1's probe,
 * the user's go of 2026-10-27), each darkened (or Night's link lightened)
 * in lightness alone to the nearest shade that reaches WCAG AA 4.5:1.
 */
describe("the theme's own colours at AA 4.5:1 (0.7.9)", () => {
    const night = base('night');
    const day = base('day');
    const cases: Array<[string, string, string, string, string]> = [
        // what, token, its value, on, the ground
        ['Night: white words on a button and the unread badge', '--accent-fill', '#3270eb', '--text-on-accent', '#ffffff'],
        ['Night: a link on the incoming bubble', '--accent', '#6091ef', '--bubble-in', '#2c2c2c'],
        ["Day's chat side: the accent as a link on white", '--chat-accent', '#387ab9', '--chat-background', '#ffffff'],
        ["Day's chat side: white words on the accent", '--chat-accent-fill', '#387ab9', '--chat-text-on-accent', '#ffffff'],
        ['Day: "Online" and "Linked" in green on white', '--positive', '#28874e', '--background', '#ffffff'],
        ["Day's chat side: \"Online\" in green on the white header", '--chat-positive', '#238069', '--chat-surface', '#ffffff'],
        ['Day: dim words on a picked chat-list row', '--text-dim', '#696969', '--selection', '#e9e9e9'],
    ];
    for (const [what, token, value, on, ground] of cases) {
        it(what, () => {
            const t = what.startsWith('Night') ? night : day;
            expect(t[token], token).toBe(value);
            expect(t[on], on).toBe(ground);
            expect(contrast(value, ground)).toBeGreaterThanOrEqual(AA_TEXT);
        });
    }

    it('keeps the hue and saturation of each colour it darkened, moving only the lightness', () => {
        for (const [was, now] of [
            ['#5b8def', '#3270eb'],
            ['#5b8def', '#6091ef'],
            ['#3b82c4', '#387ab9'],
            ['#2e9d5b', '#28874e'],
            ['#2fae8f', '#238069'],
            ['#6b6b6b', '#696969'],
        ] as const) {
            const [h0, s0] = toHsl(was);
            const [h1, s1] = toHsl(now);
            expect(Math.abs(h1 - h0), `${was} -> ${now}`).toBeLessThan(1.5);
            expect(Math.abs(s1 - s0), `${was} -> ${now}`).toBeLessThan(0.02);
        }
    });

    it("leaves Night's meta line on our own bubble at 3:1, the secondary words it is", () => {
        expect(contrast(night['--bubble-out-dim']!, night['--bubble-out']!)).toBeGreaterThanOrEqual(AA_UI);
    });
});
