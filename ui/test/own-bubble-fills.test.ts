import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACCENT_PRESETS, accentTokens, contrast } from '../src/state/accent.js';
import { THEMES, type Theme } from '../src/state/theme.js';

/*
 * A fill inside our own bubble (#134: "Play button in outgoing voice
 * messages blends into the blue bubble"). The voice note's play disc and a
 * poll's picked mark are `--accent-fill` under `--text-on-accent`; our own
 * bubble re-points the accent to its words and what sits on it to its
 * ground, so the disc stands off the bubble and its glyph off the disc, as
 * the bar and the time do, in both themes and with any accent. The rows are
 * on the chat side, so the tokens are the chat-side twins.
 */

const src = join(import.meta.dirname, '..', 'src');
const css = readFileSync(join(src, 'styles/theme.css'), 'utf8');
const bubble = readFileSync(join(src, 'views/bubble-styles.ts'), 'utf8');
const row = readFileSync(join(src, 'views/message-row.ts'), 'utf8');
const voice = readFileSync(join(src, 'views/voice-note.ts'), 'utf8');

/** A theme's chat-side tokens by their plain names, both of Day's blocks merged. */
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

/** One CSS rule's body, by its selector. */
function rule(text: string, selector: string): string {
    const at = text.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return text.slice(at, text.indexOf('}', at));
}

/** The tokens inside our own bubble: the theme's, with the bubble's re-points resolved against them. */
function ownScope(t: Record<string, string>): Record<string, string> {
    const out = { ...t };
    for (const d of rule(bubble, '.row--own .bubble').matchAll(/(--[\w-]+):\s*var\((--[\w-]+)\);/g)) out[d[1]!] = t[d[2]!]!;
    return out;
}

describe("a fill in our own bubble (#134)", () => {
    it("the voice note's play is the accent fill under what sits on the accent", () => {
        const play = rule(voice, '            .play');
        expect(play).toContain('background: var(--accent-fill);');
        expect(play).toContain('color: var(--text-on-accent);');
    });

    for (const theme of THEMES) {
        const picks: Array<readonly [string, string | null]> = [["the theme's own", null], ...Object.entries(ACCENT_PRESETS), ['auto #000080', '#000080']];
        for (const [name, hex] of picks) {
            it(`stands off the bubble, its glyph off it, in ${theme} with ${name}`, () => {
                const own = ownScope(chatTokens(theme, hex));
                const disc = own['--accent-fill']!;
                expect(contrast(disc, own['--bubble-out']!), `disc ${disc} on ${own['--bubble-out']}`).toBeGreaterThanOrEqual(3);
                expect(contrast(own['--text-on-accent']!, disc), `glyph on ${disc}`).toBeGreaterThanOrEqual(3);
            });
        }
    }

    for (const theme of THEMES) {
        it(`a danger bubble's fill is its words' colour, its glyph the bubble's, in ${theme} (RV18 L12)`, () => {
            const body = rule(row, '            .row .bubble.bubble--danger');
            const t = chatTokens(theme, null);
            const scope: Record<string, string> = { ...t };
            for (const d of body.matchAll(/(--[\w-]+):\s*var\((--[\w-]+)\);/g)) scope[d[1]!] = t[d[2]!]!;
            const disc = scope['--accent-fill']!;
            expect(disc).toBe(t['--bubble-danger-text']);
            expect(contrast(disc, t['--bubble-danger']!)).toBeGreaterThanOrEqual(3);
            expect(contrast(scope['--text-on-accent']!, disc)).toBeGreaterThanOrEqual(3);
        });
    }

    it("a sticker, which has no bubble, keeps the chat's own fill for its time pill", () => {
        expect(rule(row, '.row .bubble.bubble--sticker')).toContain('--accent-fill: inherit;');
    });
});
