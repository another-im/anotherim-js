import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCENT_PRESETS, accentTokens, contrast, mix } from '../src/state/accent.js';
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
        for (const [name, hex] of [...Object.entries(ACCENT_PRESETS), ...AUTO_SAMPLES.map((h) => [`auto ${h}`, h] as const)]) {
            it(`${name} (${hex}) reads on every surface it is drawn on`, () => {
                const t = { ...base(theme), ...accentTokens(theme, hex) };
                const pairs: Array<[string, string, string, number]> = [];
                for (const side of ['', 'chat-']) {
                    const v = (k: string) => t[`--${side}${k}`]!;
                    const where = side ? 'chat side' : 'window';
                    pairs.push(
                        [`${where}: words on a button`, v('text-on-accent'), v('accent'), AA_TEXT],
                        [`${where}: words on our own bubble`, v('bubble-out-text'), v('bubble-out'), AA_TEXT],
                        [`${where}: the read ticks on our own bubble`, v('receipt'), v('bubble-out'), AA_UI],
                        [`${where}: the accent on the background`, v('accent'), v('background'), AA_UI],
                        [`${where}: the accent on a surface`, v('accent'), v('surface'), AA_UI],
                    );
                    // The meta line (time, ticks) on our own bubble, where bubbles are
                    // drawn: Night's both sides, Day's chat side (0.7.9 T1).
                    if (theme === 'night' || side) pairs.push([`${where}: the meta line on our own bubble`, v('bubble-out-dim'), v('bubble-out'), AA_UI]);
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
