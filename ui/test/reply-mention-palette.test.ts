// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACCENT_PRESETS, accentTokens, CHIP_WASH, contrast, MENTION_DIM, MENTION_TINT, mix } from '../src/state/accent.js';
import { THEMES, type Theme } from '../src/state/theme.js';
import type { Message } from '../src/protocol/model.js';
import { nickHue, nickStyle, useTints } from '../src/views/tint.js';
import '../src/views/features.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * Replies, mentions and room names in the theme's palette (the user,
 * 2026-11-04: "mentions and responses are out of palette (esp. in dark
 * theme)"). A reply quote's name, a forward's header and a mention chip are
 * the accent as words (`--accent-strong`), 4.5:1 off the incoming bubble,
 * its mentions-me tint and a chip's wash, in both themes and with every
 * accent; our own bubble writes them in its words. A room-mate's name keeps
 * its XEP-0392 hue at the theme's OKLCH lightness, every hue 4.5:1 off the
 * bubble and the panels.
 */

const src = join(import.meta.dirname, '..', 'src');
const css = readFileSync(join(src, 'styles/theme.css'), 'utf8');
const row = readFileSync(join(src, 'views/message-row.ts'), 'utf8');
const bubble = readFileSync(join(src, 'views/bubble-styles.ts'), 'utf8');
const linkify = readFileSync(join(src, 'views/linkify.ts'), 'utf8');
// The room's people rows' look (occupantStyles).
const details = readFileSync(join(src, 'views/list-row.ts'), 'utf8');

/** A theme's tokens, both of Day's blocks merged, the twins defaulting to their tokens. */
function base(theme: Theme): Record<string, string> {
    const out: Record<string, string> = {};
    for (const m of css.matchAll(new RegExp(`\\[data-theme='${theme}'\\]\\s*\\{([^}]*)\\}`, 'g'))) {
        for (const d of m[1]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[d[1]!] = d[2]!.trim();
    }
    for (const k of Object.keys(out)) if (!k.startsWith('--chat-') && !(`--chat-${k.slice(2)}` in out)) out[`--chat-${k.slice(2)}`] = out[k]!;
    return out;
}

/** One CSS rule's body, by its selector, as the source has it. */
function rule(text: string, selector: string): string {
    const at = text.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return text.slice(at, text.indexOf('}', at));
}

/** An OKLCH colour in sRGB as an engine draws it: each channel clipped to the gamut. */
function oklchHex(l: number, c: number, h: number): string {
    const a = c * Math.cos((h * Math.PI) / 180);
    const b = c * Math.sin((h * Math.PI) / 180);
    const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const lin = [
        4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
        -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
        -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
    ];
    const enc = (x: number) => {
        const v = Math.min(1, Math.max(0, x));
        return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    };
    return `#${lin.map((x) => Math.round(enc(x) * 255).toString(16).padStart(2, '0')).join('')}`;
}

const AA = 4.5;

/** The incoming bubble's words in the accent family, where bubbles are drawn: Night's both sides, Day's chat side. */
function strongPairs(t: Record<string, string>, theme: Theme): Array<[string, string, string]> {
    const out: Array<[string, string, string]> = [];
    for (const side of theme === 'night' ? ['', 'chat-'] : ['chat-']) {
        const v = (k: string) => t[`--${side}${k}`]!;
        const tint = mix(v('accent'), v('bubble-in'), MENTION_TINT);
        out.push(
            [`${side}a quote's name on the bubble`, v('accent-strong'), v('bubble-in')],
            [`${side}a quote's name on the mention tint`, v('accent-strong'), tint],
            [`${side}a chip on its wash`, v('accent-strong'), mix(v('accent'), v('bubble-in'), CHIP_WASH)],
            [`${side}the dim words on the mention tint`, mix(v('text-dim'), v('text-primary'), MENTION_DIM), tint],
            [`${side}the words on the mention tint`, v('text-primary'), tint],
        );
    }
    return out;
}

describe('a reply quote and a mention in the accent', () => {
    for (const theme of THEMES) {
        const picks: Array<readonly [string, string | null]> = [["the theme's own", null], ...Object.entries(ACCENT_PRESETS)];
        for (const [name, hex] of picks) {
            it(`${theme}, ${name} accent: 4.5:1 on the bubble, its mention tint and a chip's wash`, () => {
                const t = { ...base(theme), ...(hex ? accentTokens(theme, hex) : {}) };
                const failing = strongPairs(t, theme)
                    .map(([what, fg, bg]) => ({ what, fg, bg, got: Math.round(contrast(fg, bg) * 100) / 100 }))
                    .filter((p) => p.got < AA);
                expect(failing).toEqual([]);
            });
        }
    }

    it("is the accent family's shade further from the ground: Night's lighter, Day's deeper", () => {
        const night = base('night');
        const day = base('day');
        expect(night['--accent-strong']).toBe(night['--accent2']);
        expect(day['--accent-strong']).toBe(day['--accent-deep']);
        expect(day['--chat-accent-strong']).toBe(day['--chat-accent-deep']);
    });

    it('draws the quote, a forward and a chip from the tokens, our own bubble in its words', () => {
        expect(rule(row, '.quote .who')).toContain('color: var(--accent-strong);');
        expect(row).toMatch(/\.forwarded \{\s*color: var\(--accent-strong\);/);
        expect(rule(linkify, '    .mention')).toContain('color: var(--accent-strong);');
        expect(rule(row, '.row .bubble.bubble--mention')).toContain(`color-mix(in srgb, var(--accent) ${Math.round(MENTION_TINT * 100)}%, var(--bubble-in))`);
        expect(rule(row, '.row .bubble.bubble--mention')).toContain(`--mention-dim: color-mix(in srgb, var(--text-dim) ${Math.round(MENTION_DIM * 100)}%, var(--text-primary));`);
        expect(rule(row, '.row .bubble.bubble--mention > *')).toContain('--text-dim: var(--mention-dim);');
        expect(rule(linkify, '    .mention')).toContain(`color-mix(in srgb, var(--accent) ${Math.round(CHIP_WASH * 100)}%, transparent)`);
        expect(rule(row, '.row .bubble.bubble--mention > *')).toContain('--accent: var(--accent-strong);');
        expect(rule(row, '.bubble--mention .mention')).toContain('background: none;');
        expect(rule(bubble, '.row--own .bubble')).toContain('--accent-strong: var(--bubble-out-text);');
        expect(rule(row, '.row .bubble.bubble--danger')).toContain('--accent-strong: var(--bubble-danger-text);');
        // No colour of their own in these rules.
        for (const r of [rule(row, '.quote .who'), rule(row, '.row .bubble.bubble--mention'), rule(row, '            .nick'), rule(linkify, '    .mention')]) {
            expect(r).not.toMatch(/#[0-9a-f]{3,8}\b/i);
        }
    });

    it('a chosen accent writes the strong shade on both of Day\'s sides', () => {
        const day = accentTokens('day', '#ff69b4');
        expect(day['--accent-strong']).toBeTruthy();
        expect(day['--chat-accent-strong']).toBeTruthy();
        const night = accentTokens('night', '#000080');
        expect(night['--accent-strong']).toBe(night['--chat-accent-strong']);
    });
});

describe("a room-mate's name in its XEP-0392 hue", () => {
    it('takes the hue of the colour tacky gives, in OKLCH degrees', () => {
        // tlasol's violet of the user's screenshot, a red, a green, a blue.
        expect(Number(nickHue('#8c4fff'))).toBeCloseTo(293.4, 0);
        expect(Number(nickHue('#ff0000'))).toBeCloseTo(29.2, 0);
        expect(Number(nickHue('#00ff00'))).toBeCloseTo(142.5, 0);
        expect(Number(nickHue('#0000ff'))).toBeCloseTo(264.1, 0);
        expect(nickHue('#808080')).toBe('');
        expect(nickHue('violet')).toBe('');
        expect(nickStyle('#8c4fff')).toBe('--tint:#8c4fff;--tint-h:293.4');
        expect(nickStyle('#808080')).toBe('--tint:#808080');
        expect(nickStyle('')).toBe('');
    });

    for (const theme of THEMES) {
        it(`${theme}: every hue at 4.5:1 on the bubble, its mention tint and the panels`, () => {
            const t = base(theme);
            const failing: string[] = [];
            for (const side of theme === 'night' ? [''] : ['', 'chat-']) {
                const v = (k: string) => t[`--${side}${k}`]!;
                const l = parseFloat(v('nick-l')) / 100;
                const c = parseFloat(v('nick-c'));
                // Day's window draws no bubble; its panels are the occupant list's.
                const grounds = theme === 'day' && !side ? ['surface', 'background', 'background2'] : ['bubble-in', 'surface', 'background', 'background2', 'menu-hover'];
                const all = grounds.map((g) => [g, v(g)] as const);
                if (theme === 'night' || side) all.push(['the mention tint', mix(v('accent'), v('bubble-in'), MENTION_TINT)]);
                for (let h = 0; h < 360; h++) {
                    const fg = oklchHex(l, c, h);
                    for (const [g, bg] of all) {
                        const got = contrast(fg, bg);
                        if (got < AA) failing.push(`${side}hue ${h} ${fg} on ${g} ${bg}: ${got.toFixed(2)}`);
                    }
                }
            }
            expect(failing.slice(0, 5)).toEqual([]);
        });
    }

    it('draws the name in that hue where the engine has oklch(), the colour itself where not', () => {
        expect(rule(row, '            .nick')).toContain('color: var(--tint, var(--accent-strong));');
        expect(rule(row, '.nick.hued')).toContain('color: oklch(var(--nick-l) var(--nick-c) var(--tint-h));');
        expect(rule(details, '.nickline strong.hued')).toContain('color: oklch(var(--nick-l) var(--nick-c) var(--tint-h));');
    });

    it('puts the hue on the row, and nothing until the colour lands', async () => {
        const colours: Record<string, string> = {};
        useTints({ jid: () => '', nick: (n) => colours[n] ?? '', subscribe: () => () => {} });
        try {
            const el = document.createElement('aim-message-row') as AimMessageRow;
            document.body.append(el);
            const m: Message = {
                timestamp: 1,
                is_outgoing: false,
                edited: false,
                edited_ts: 0,
                retracted: false,
                reply_to_ts: 0,
                reactions: {},
                from_jid: 'room@muc.example/tlasol',
                nick: 'tlasol',
                content: { type: 'text', body: 'hi' },
            };
            el.message = m;
            el.showNick = true;
            await el.updateComplete;
            const nick = () => el.shadowRoot!.querySelector<HTMLElement>('.nick')!;
            expect(nick().classList.contains('hued')).toBe(false);
            expect(nick().getAttribute('style')).toBeNull();
            colours.tlasol = '#8c4fff';
            el.message = { ...m };
            await el.updateComplete;
            expect(nick().classList.contains('hued')).toBe(true);
            expect(nick().style.getPropertyValue('--tint')).toBe('#8c4fff');
            expect(nick().style.getPropertyValue('--tint-h')).toBe('293.4');
            el.remove();
        } finally {
            useTints(null);
        }
    });
});
