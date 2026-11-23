import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACCENT_PRESETS, accentTokens, contrast, mix } from '../src/state/accent.js';
import { THEMES, type Theme } from '../src/state/theme.js';

/*
 * The row a jump lands on (#152: "clicking a reply quote highlights the
 * quoted message with an outline in the accent colour; own bubbles have the
 * same colour, so the highlight is invisible on own messages"). The mark is
 * a band over the whole row, a translucent wash of the accent, not a ring
 * round the bubble: it comes on at once, leaves on a fade, and stands still
 * under prefers-reduced-motion. The wash must read off every ground a row
 * is drawn on -- the window, the wallpaper -- in both themes and with any
 * accent, our own bubble's included. One rule serves every jump (a quote, a
 * pin, a search hit, Ctrl+Up): they all set `highlight` on the history.
 */

const src = join(import.meta.dirname, '..', 'src');
const row = readFileSync(join(src, 'views/message-row.ts'), 'utf8');
const css = readFileSync(join(src, 'styles/theme.css'), 'utf8');

/** One CSS rule's body, by its selector (the first rule that opens with it). */
function rule(text: string, selector: string): string {
    const at = text.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return text.slice(at, text.indexOf('}', at));
}

/** A theme's chat-side tokens by their plain names. */
function chatTokens(theme: Theme, hex: string | null): Record<string, string> {
    const all: Record<string, string> = {};
    for (const m of css.matchAll(new RegExp(`\\[data-theme='${theme}'\\]\\s*\\{([^}]*)\\}`, 'g'))) {
        for (const d of m[1]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) all[d[1]!] = d[2]!.trim();
    }
    Object.assign(all, hex ? accentTokens(theme, hex) : {});
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(all)) if (!k.startsWith('--chat-')) out[k] = all[`--chat-${k.slice(2)}`] ?? v;
    return out;
}

/** The band's rule, and the accent's share in its wash (0-100). */
const band = () => rule(row, '            :host([highlighted])');
const share = () => Number(/color-mix\(in srgb, var\(--accent\) (\d+)%, transparent\)/.exec(band())?.[1]);

describe('the row a jump lands on (#152)', () => {
    it('is banded whole, in a translucent wash of the accent, not ringed at the bubble', () => {
        expect(band()).toContain('background-color: color-mix(in srgb, var(--accent)');
        expect(share()).toBeGreaterThan(0);
        expect(share()).toBeLessThan(50);
        // The band is on the host, so it spans the row; no rule paints the
        // bubble for it any more (that ring vanished on our own bubble).
        expect(row).not.toMatch(/:host\(\[highlighted\]\)\s+\.bubble/);
        expect(row).not.toMatch(/:host\(\[highlighted\]\)[^{]*\{[^}]*box-shadow/);
    });

    it('comes on at once and leaves on a fade, which less motion turns off', () => {
        expect(band()).toContain('transition: none;');
        expect(rule(row, '            :host')).toMatch(/transition: background-color \d+ms/);
        const quiet = row.indexOf('@media (prefers-reduced-motion: reduce)', row.indexOf(':host([highlighted]) {'));
        expect(quiet).toBeGreaterThan(0);
        expect(row.slice(quiet, row.indexOf('}', row.indexOf(':host', quiet)))).toContain('transition: none;');
    });

    for (const theme of THEMES) {
        const picks: Array<readonly [string, string | null]> = [["the theme's own", null], ...Object.entries(ACCENT_PRESETS), ['auto #000080', '#000080']];
        for (const [name, hex] of picks) {
            it(`reads off the window and the wallpaper in ${theme} with ${name}`, () => {
                const t = chatTokens(theme, hex);
                for (const ground of ['--background', '--wallpaper-fill']) {
                    const under = t[ground]!;
                    const washed = mix(t['--accent']!, under, share() / 100);
                    // Perceptibly apart: a 1.2:1 step is what tells a hover from
                    // its ground; the wash's own tint does the rest.
                    expect(contrast(washed, under), `${ground} ${under} under ${washed}`).toBeGreaterThanOrEqual(1.2);
                }
            });
        }
    }
});
